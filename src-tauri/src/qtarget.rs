//! Locate the single table a join-free `SELECT` reads, so a result row can be
//! edited as a form. This is a parse only; PK, view and read-only checks belong
//! to the caller.

use crate::query::split_statements;
use crate::types::{Dialect, QueryTarget};

#[derive(Debug, Clone, PartialEq, Eq)]
enum Token {
    Word { text: String, quoted: bool },
    Number,
    Symbol(char),
}

impl Token {
    fn ident(&self) -> Option<&str> {
        match self {
            Token::Word { text, .. } => Some(text),
            _ => None,
        }
    }

    fn keyword(&self, word: &str) -> bool {
        matches!(self, Token::Word { text, quoted: false } if text.eq_ignore_ascii_case(word))
    }

    fn symbol(&self, symbol: char) -> bool {
        matches!(self, Token::Symbol(found) if *found == symbol)
    }
}

fn is_ident_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_' || c == '$'
}

fn skip_line(text: &str, start: usize) -> usize {
    match text[start..].find('\n') {
        Some(index) => start + index + 1,
        None => text.len(),
    }
}

fn skip_block(text: &str, start: usize) -> usize {
    match text[start + 2..].find("*/") {
        Some(index) => start + 2 + index + 2,
        None => text.len(),
    }
}

fn skip_quote(text: &str, start: usize, quote: char) -> usize {
    let mut i = start + quote.len_utf8();
    while i < text.len() {
        let ch = text[i..].chars().next().unwrap_or(' ');
        i += ch.len_utf8();
        if ch == '\\' {
            if let Some(next) = text[i..].chars().next() {
                i += next.len_utf8();
            }
        } else if ch == quote {
            if text[i..].starts_with(quote) {
                i += quote.len_utf8();
            } else {
                return i;
            }
        }
    }
    i
}

fn quoted_ident(text: &str, start: usize, quote: char) -> (String, usize) {
    let mut value = String::new();
    let mut i = start + quote.len_utf8();
    while i < text.len() {
        let ch = text[i..].chars().next().unwrap_or(' ');
        i += ch.len_utf8();
        if ch == quote {
            if text[i..].starts_with(quote) {
                value.push(quote);
                i += quote.len_utf8();
            } else {
                return (value, i);
            }
        } else {
            value.push(ch);
        }
    }
    (value, i)
}

fn skip_dollar_quote(text: &str, start: usize) -> Option<usize> {
    let rest = &text[start + 1..];
    let mut tag_end = None;
    for (index, ch) in rest.char_indices() {
        if ch == '$' {
            tag_end = Some(index);
            break;
        }
        if !is_ident_char(ch) {
            return None;
        }
    }
    let tag_end = tag_end?;
    let tag = &rest[..tag_end];
    let closing = format!("${tag}$");
    let body_start = start + 1 + tag_end + 1;
    Some(match text[body_start..].find(&closing) {
        Some(index) => body_start + index + closing.len(),
        None => text.len(),
    })
}

fn lex(dialect: Dialect, text: &str) -> Vec<Token> {
    let mut tokens = Vec::new();
    let mut i = 0usize;
    while i < text.len() {
        let ch = match text[i..].chars().next() {
            Some(ch) => ch,
            None => break,
        };
        let len = ch.len_utf8();
        match ch {
            '\'' => i = skip_quote(text, i, '\''),
            '"' if dialect == Dialect::Postgres => {
                let (value, end) = quoted_ident(text, i, '"');
                tokens.push(Token::Word {
                    text: value,
                    quoted: true,
                });
                i = end;
            }
            '"' => i = skip_quote(text, i, '"'),
            '`' if dialect != Dialect::Postgres => {
                let (value, end) = quoted_ident(text, i, '`');
                tokens.push(Token::Word {
                    text: value,
                    quoted: true,
                });
                i = end;
            }
            '-' if text[i..].starts_with("--") => i = skip_line(text, i),
            '#' if dialect != Dialect::Postgres => i = skip_line(text, i),
            '/' if text[i..].starts_with("/*") => i = skip_block(text, i),
            '$' if dialect == Dialect::Postgres => {
                if let Some(end) = skip_dollar_quote(text, i) {
                    i = end;
                } else {
                    tokens.push(Token::Symbol('$'));
                    i += len;
                }
            }
            ch if is_ident_char(ch) => {
                let mut end = i + len;
                while end < text.len() {
                    match text[end..].chars().next() {
                        Some(next) if is_ident_char(next) => end += next.len_utf8(),
                        _ => break,
                    }
                }
                tokens.push(Token::Word {
                    text: text[i..end].to_string(),
                    quoted: false,
                });
                i = end;
            }
            ch if ch.is_ascii_digit() => {
                tokens.push(Token::Number);
                i += len;
            }
            ch if ch.is_whitespace() => i += len,
            _ => {
                tokens.push(Token::Symbol(ch));
                i += len;
            }
        }
    }
    tokens
}

fn find_from(tokens: &[Token], start: usize) -> Option<usize> {
    let mut depth = 0usize;
    for (index, token) in tokens.iter().enumerate().skip(start) {
        if token.symbol('(') {
            depth += 1;
        } else if token.symbol(')') {
            depth = depth.saturating_sub(1);
        } else if depth == 0 && token.keyword("from") {
            return Some(index);
        }
    }
    None
}

fn clause_word(token: &Token) -> bool {
    [
        "where", "order", "limit", "offset", "group", "having", "union", "intersect", "except",
        "into", "for", "window", "qualify", "returning", "fetch", "select", "from", "only",
        "lateral", "tablesample", "partition", "rows",
    ]
    .iter()
    .any(|word| token.keyword(word))
}

struct Table {
    database: String,
    schema: String,
    table: String,
    alias: Option<String>,
}

fn parse_from(
    dialect: Dialect,
    database: &str,
    schema: &str,
    tokens: &[Token],
    start: usize,
) -> Option<(Table, usize)> {
    let first = tokens.get(start)?;
    if clause_word(first) {
        return None;
    }
    let mut parts = vec![first.ident()?.to_string()];
    let mut index = start + 1;
    while tokens.get(index).is_some_and(|token| token.symbol('.')) {
        let part = tokens.get(index + 1)?.ident()?;
        parts.push(part.to_string());
        index += 2;
    }
    if parts.len() > 2 {
        return None;
    }
    let mut alias = None;
    if tokens.get(index).is_some_and(|token| token.keyword("as")) {
        alias = Some(tokens.get(index + 1)?.ident()?.to_string());
        index += 2;
    } else if let Some(token) = tokens.get(index) {
        if token.ident().is_some() && !clause_word(token) {
            alias = Some(token.ident()?.to_string());
            index += 1;
        }
    }
    let (database, schema, table) = match parts.as_slice() {
        [table] => (database.to_string(), schema.to_string(), table.clone()),
        [schema, table] if dialect == Dialect::Postgres => {
            (database.to_string(), schema.clone(), table.clone())
        }
        [database, table] => (database.clone(), database.clone(), table.clone()),
        _ => return None,
    };
    Some((
        Table {
            database,
            schema,
            table,
            alias,
        },
        index,
    ))
}

enum Item {
    All,
    Column(String),
}

fn matches_qualifier(qualifier: &str, table: &Table) -> bool {
    let same = |value: &str| value.eq_ignore_ascii_case(qualifier);
    table.alias.as_deref().is_some_and(same) || same(&table.table)
}

fn select_item(tokens: &[Token], table: &Table) -> Option<Item> {
    match tokens {
        [token] if token.symbol('*') => Some(Item::All),
        [qualifier, dot, star] if qualifier.ident().is_some() && dot.symbol('.') && star.symbol('*') => {
            matches_qualifier(qualifier.ident()?, table).then_some(Item::All)
        }
        [ident] if ident.ident().is_some() => Some(Item::Column(ident.ident()?.to_string())),
        [ident, output] if ident.ident().is_some() && output.ident().is_some() => {
            Some(Item::Column(ident.ident()?.to_string()))
        }
        [qualifier, dot, ident]
            if qualifier.ident().is_some() && dot.symbol('.') && ident.ident().is_some() =>
        {
            matches_qualifier(qualifier.ident()?, table)
                .then_some(Item::Column(ident.ident()?.to_string()))
        }
        [qualifier, dot, ident, output]
            if qualifier.ident().is_some()
                && dot.symbol('.')
                && ident.ident().is_some()
                && output.ident().is_some() =>
        {
            matches_qualifier(qualifier.ident()?, table)
                .then_some(Item::Column(ident.ident()?.to_string()))
        }
        [ident, as_word, alias] if ident.ident().is_some() && as_word.keyword("as") && alias.ident().is_some() => {
            Some(Item::Column(ident.ident()?.to_string()))
        }
        [qualifier, dot, ident, as_word, alias]
            if qualifier.ident().is_some()
                && dot.symbol('.')
                && ident.ident().is_some()
                && as_word.keyword("as")
                && alias.ident().is_some() =>
        {
            matches_qualifier(qualifier.ident()?, table)
                .then_some(Item::Column(ident.ident()?.to_string()))
        }
        _ => None,
    }
}

fn parse_select(tokens: &[Token], table: &Table) -> Option<Option<Vec<String>>> {
    let mut items: Vec<Vec<Token>> = Vec::new();
    let mut current: Vec<Token> = Vec::new();
    let mut depth = 0usize;
    for token in tokens {
        if token.symbol('(') {
            depth += 1;
        } else if token.symbol(')') {
            depth = depth.saturating_sub(1);
        }
        if depth == 0 && token.symbol(',') {
            if current.is_empty() {
                return None;
            }
            items.push(std::mem::take(&mut current));
        } else {
            current.push(token.clone());
        }
    }
    if current.is_empty() {
        return None;
    }
    items.push(current);

    let mut all = false;
    let mut columns: Vec<String> = Vec::new();
    for item in &items {
        match select_item(item, table)? {
            Item::All => {
                if all || !columns.is_empty() {
                    return None;
                }
                all = true;
            }
            Item::Column(name) => {
                if all {
                    return None;
                }
                columns.push(name);
            }
        }
    }
    if all {
        return Some(None);
    }
    let unique: std::collections::HashSet<String> =
        columns.iter().map(|name| name.to_lowercase()).collect();
    if unique.len() != columns.len() {
        return None;
    }
    Some(Some(columns))
}

fn valid_tail(tokens: &[Token]) -> bool {
    let mut depth = 0usize;
    for token in tokens {
        if token.symbol('(') {
            depth += 1;
            continue;
        }
        if token.symbol(')') {
            if depth == 0 {
                return false;
            }
            depth -= 1;
            continue;
        }
        if depth > 0 {
            continue;
        }
        if token.symbol(',') {
            return false;
        }
        if [
            "group",
            "having",
            "union",
            "intersect",
            "except",
            "into",
            "for",
            "window",
            "qualify",
            "returning",
            "fetch",
            "select",
            "from",
        ]
        .iter()
        .any(|word| token.keyword(word))
        {
            return false;
        }
    }
    depth == 0
}

pub fn target(
    dialect: Dialect,
    database: &str,
    schema: &str,
    sql: &str,
) -> Option<QueryTarget> {
    if dialect == Dialect::Mongodb {
        return None;
    }
    let statements = split_statements(sql);
    if statements.len() != 1 {
        return None;
    }
    let tokens: Vec<Token> = lex(dialect, &statements[0])
        .into_iter()
        .filter(|token| !token.symbol(';'))
        .collect();
    if !tokens.first()?.keyword("select") {
        return None;
    }
    let mut index = 1;
    if tokens.get(index).is_some_and(|token| token.keyword("distinct")) {
        return None;
    }
    if tokens.get(index).is_some_and(|token| token.keyword("all")) {
        index += 1;
    }
    let from = find_from(&tokens, index)?;
    if tokens[from + 1..].iter().any(|token| token.keyword("join")) {
        return None;
    }
    let (table, next) = parse_from(dialect, database, schema, &tokens, from + 1)?;
    if !valid_tail(&tokens[next..]) {
        return None;
    }
    let columns = parse_select(&tokens[index..from], &table)?;
    Some(QueryTarget {
        database: table.database,
        schema: table.schema,
        table: table.table,
        columns,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn check(sql: &str) -> Option<QueryTarget> {
        target(Dialect::Postgres, "app", "public", sql)
    }

    #[test]
    fn accepts_a_single_table_and_plain_columns() {
        let found = check("select * from app.customers").expect("target");
        assert_eq!(found.table, "customers");
        assert_eq!(found.schema, "app");
        assert_eq!(found.database, "app");
        assert_eq!(found.columns, None);

        let found = check("SELECT c.id, c.name FROM app.customers c WHERE c.id > 10 ORDER BY c.id LIMIT 5")
            .expect("target");
        assert_eq!(found.table, "customers");
        assert_eq!(found.columns.as_deref(), Some(&["id".to_string(), "name".to_string()][..]));
    }

    #[test]
    fn accepts_quoted_and_aliased_columns() {
        let found = check("select \"Id\", name as label from public.\"Users\" u").expect("target");
        assert_eq!(found.table, "Users");
        assert_eq!(
            found.columns,
            Some(vec!["Id".to_string(), "name".to_string()])
        );

        let found = check("select c.name label from customers c").expect("implicit alias");
        assert_eq!(found.columns, Some(vec!["name".to_string()]));
    }

    #[test]
    fn accepts_where_subqueries_without_joins() {
        assert!(check(
            "select * from customers where id in (select customer_id from orders)"
        )
        .is_some());
    }

    #[test]
    fn ignores_join_words_in_strings_and_quoted_identifiers() {
        assert!(check("select * from t where note = 'JOIN left join'").is_some());
        let found = check("select \"join\" from t").expect("column named join");
        assert_eq!(found.columns, Some(vec!["join".to_string()]));
    }

    #[test]
    fn refuses_joins_at_any_depth() {
        assert!(check("select * from a join b on a.id = b.id").is_none());
        assert!(check("select * from a left outer join b using (id)").is_none());
        assert!(check("select * from a where id in (select id from b join c on b.id = c.id)").is_none());
    }

    #[test]
    fn refuses_grouping_unions_and_derived_tables() {
        assert!(check("select country, count(*) from t group by country").is_none());
        assert!(check("select distinct country from t").is_none());
        assert!(check("select id from a union select id from b").is_none());
        assert!(check("select * from (select * from t) x").is_none());
        assert!(check("select * from a, b").is_none());
    }

    #[test]
    fn refuses_expressions_and_foreign_clauses() {
        assert!(check("select id + 1 from t").is_none());
        assert!(check("select count(*) from t").is_none());
        assert!(check("select id::text from t").is_none());
        assert!(check("select * from t for update").is_none());
        assert!(check("select * into copy from t").is_none());
        assert!(check("select * from only t").is_none());
    }

    #[test]
    fn resolves_mysql_and_postgres_qualifiers() {
        let mysql = target(Dialect::Mysql, "app", "app", "select * from shop.orders").expect("target");
        assert_eq!(mysql.database, "shop");
        assert_eq!(mysql.schema, "shop");
        assert_eq!(mysql.table, "orders");

        let postgres = check("select * from analytics.daily_revenue").expect("target");
        assert_eq!(postgres.database, "app");
        assert_eq!(postgres.schema, "analytics");
        assert_eq!(postgres.table, "daily_revenue");
    }

    #[test]
    fn refuses_three_part_names_and_duplicate_columns() {
        assert!(check("select * from app.analytics.daily_revenue").is_none());
        assert!(check("select id, ID from t").is_none());
        assert!(target(Dialect::Mongodb, "app", "app", "select * from t").is_none());
        assert!(check("select * from t; select * from u").is_none());
    }
}

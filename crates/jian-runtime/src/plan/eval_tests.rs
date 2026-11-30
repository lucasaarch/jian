//! Expressions give what `JavaScript` gives, and say what is wrong where it would go on with
//! nothing.

use std::collections::BTreeMap;
use std::sync::Arc;

use serde_json::{Value, json};

use super::eval::{Eval, Names};
use super::meter::Meter;
use super::parse::parse;
use super::value::Val;

fn names() -> Names {
    let data = json!({
        "team": { "members": [
            { "id": 1, "name": "Ana", "level": "senior", "tags": ["a", "b"] },
            { "id": 2, "name": "Bo", "level": "junior", "tags": [] },
            { "id": 3, "name": "Cy", "level": "senior", "tags": ["b"] }
        ], "total": 3 },
        "spent": [[{ "amount": 10.5 }, { "amount": 5 }], [], [{ "amount": 100 }]],
        "levels": [{ "level": "senior", "limit": 20 }, { "level": "junior", "limit": 5 }],
        "log": "INFO start\nERROR disk 42 full\nINFO go\nERROR net 7 down",
        "big": 9_007_199_254_740_993_i64,
        "word": "Olá, 日本 🎉",
        "none": null,
        "nums": [10, 9, 2, 33, 1]
    });
    let Value::Object(data) = data else {
        return BTreeMap::new();
    };
    data.into_iter()
        .map(|(key, value)| (Arc::from(key), Val::from_json(value).unwrap()))
        .collect()
}

fn run(text: &str) -> Result<Value, String> {
    let names = names();
    let mut meter = Meter::default();
    let parsed = parse(text).map_err(|e| e.to_string())?;
    meter
        .timed(|meter| Eval::new(meter, &names).eval(&parsed.expr))
        .map(|value| value.json())
        .map_err(|e| e.to_string())
}

fn gives(text: &str, expected: &Value) {
    assert_eq!(run(text).as_ref(), Ok(expected), "{text}");
}

fn fails(text: &str, saying: &[&str]) {
    let error = run(text).expect_err(text);
    for part in saying {
        assert!(error.contains(part), "{text}: {error}");
    }
}

#[test]
fn values_operators_and_choices() {
    for (text, expected) in [
        ("1 + 2 * 3 - 4 / 2", json!(5)),
        ("(1 + 2) * 3 % 4", json!(1)),
        ("-2 - -3", json!(1)),
        ("10 / 4", json!(2.5)),
        ("1 / 0", json!(null)),
        ("'a' + 1 + 2", json!("a12")),
        ("1 + 2 + 'a'", json!("3a")),
        ("`${1 + 1} of ${`${'x'}`}`", json!("2 of x")),
        ("1 < 2 && 'b' > 'a' && !(1 >= 2)", json!(true)),
        ("0 || '' || 'x'", json!("x")),
        ("none ?? 'x'", json!("x")),
        ("0 ?? 'x'", json!(0)),
        ("1 == '1'", json!(true)),
        ("1 === '1'", json!(false)),
        ("null == undefined", json!(true)),
        ("null === undefined", json!(false)),
        ("true ? 1 : false ? 2 : 3", json!(1)),
        (
            "typeof 'x' + typeof 1 + typeof undefined",
            json!("stringnumberundefined"),
        ),
        ("big", json!(9_007_199_254_740_993_i64)),
        ("big === 9007199254740992", json!(false)),
        ("big + 1", json!(9_007_199_254_740_994_i64)),
        ("+'12.5' + 0.5", json!(13)),
        ("0.1 + 0.2", json!(0.300_000_000_000_000_04)),
        ("1_000 + 1e3", json!(2000)),
        ("[1, ...[2, 3], 4]", json!([1, 2, 3, 4])),
        (
            "({a: 1, 'b c': 2, ['d' + 1]: 3})",
            json!({"a": 1, "b c": 2, "d1": 3}),
        ),
        ("{...{a: 1, b: 2}, b: 3}", json!({"a": 1, "b": 3})),
        ("team.members[0]['name']", json!("Ana")),
        ("team?.nothing?.deeper.still", json!(null)),
        ("none?.x?.y", json!(null)),
        ("const a = 2; const b = a * 3; return b + 1", json!(7)),
        ("1 // a comment", json!(1)),
        ("await team.total", json!(3)),
        ("{team}.team.total", json!(3)),
    ] {
        gives(text, &expected);
    }
}

#[test]
fn lists_and_objects() {
    for (text, expected) in [
        ("team.members.map(m => m.name)", json!(["Ana", "Bo", "Cy"])),
        (
            "team.members.map(({name, id: n}) => `${n}${name}`)",
            json!(["1Ana", "2Bo", "3Cy"]),
        ),
        (
            "team.members.map((m, i) => i).filter(Boolean)",
            json!([1, 2]),
        ),
        (
            "team.members.filter(m => m.level === 'senior').length",
            json!(2),
        ),
        ("team.members.find(m => m.id == 2).name", json!("Bo")),
        (
            "team.members.find(m => m.id == 9)?.name ?? 'nobody'",
            json!("nobody"),
        ),
        ("team.members.findIndex(m => m.id == 3)", json!(2)),
        ("team.members.some(m => m.id > 2)", json!(true)),
        ("team.members.every(m => m.id > 2)", json!(false)),
        (
            "[...new Set(team.members.map(m => m.level))]",
            json!(["senior", "junior"]),
        ),
        ("new Set([1, 1, '1']).size", json!(2)),
        ("nums.sort()", json!([1, 2, 9, 10, 33])),
        ("nums.sort((a, b) => b - a)", json!([33, 10, 9, 2, 1])),
        ("nums.toSorted((a, b) => a - b)[0]", json!(1)),
        ("['b', 'a'].sort()", json!(["a", "b"])),
        ("nums.slice(1, -1)", json!([9, 2, 33])),
        ("nums.slice(-2)", json!([33, 1])),
        ("nums.reverse().at(-1)", json!(10)),
        ("nums.includes(33) && nums.indexOf(2) === 2", json!(true)),
        ("nums.reduce((s, n) => s + n, 0)", json!(55)),
        ("nums.reduce((s, n) => s + n)", json!(55)),
        ("Math.max(...nums) - Math.min(...nums)", json!(32)),
        ("[[1, [2]], [3]].flat()", json!([1, [2], 3])),
        ("team.members.flatMap(m => m.tags)", json!(["a", "b", "b"])),
        ("[1, null, 'x'].join('-')", json!("1--x")),
        ("[1].concat([2], 3)", json!([1, 2, 3])),
        ("Object.keys({b: 1, a: 2})", json!(["a", "b"])),
        (
            "Object.entries({a: 1}).map(([k, v]) => k + v)",
            json!(["a1"]),
        ),
        (
            "Object.fromEntries(team.members.map(m => [m.id, m.name]))",
            json!({"1": "Ana", "2": "Bo", "3": "Cy"}),
        ),
        (
            "Object.entries(Object.groupBy(team.members, m => m.level)).map(([k, v]) => ({k, n: v.length}))",
            json!([{"k": "junior", "n": 1}, {"k": "senior", "n": 2}]),
        ),
        ("Array.from({length: 3}, (_, i) => i * 2)", json!([0, 2, 4])),
        ("Array.isArray(nums) && !Array.isArray(team)", json!(true)),
        ("['1', '2'].map(Number)", json!([1, 2])),
        (
            "team.members.map(m => { const n = m.name; return n.length; })",
            json!([3, 2, 2]),
        ),
        (
            "spent.map(s => s.reduce((t, e) => t + e.amount, 0))",
            json!([15.5, 0, 100]),
        ),
        (
            "team.members.map((m, i) => ({name: m.name, over: spent[i].reduce((s, e) => s + e.amount, 0) - levels.find(l => l.level == m.level).limit})).filter(x => x.over > 0)",
            json!([{"name": "Cy", "over": 80}]),
        ),
        (
            "Math.round(2.5) + Math.floor(-1.5) + Math.abs(-3)",
            json!(4),
        ),
        ("JSON.parse('[1,{\"a\":2}]')[1].a", json!(2)),
        ("JSON.stringify({a: [1, 'x']})", json!("{\"a\":[1,\"x\"]}")),
        (
            "(2.456).toFixed(1) + String(1) + parseInt('12px')",
            json!("2.5112"),
        ),
    ] {
        gives(text, &expected);
    }
}

#[test]
fn text_and_regular_expressions() {
    for (text, expected) in [
        (
            "log.split('\\n').filter(l => l.startsWith('ERROR')).length",
            json!(2),
        ),
        (
            "log.split('\\n').filter(l => /error/i.test(l))[0]",
            json!("ERROR disk 42 full"),
        ),
        ("log.match(/\\d+/g).map(Number)", json!([42, 7])),
        ("log.match(/ERROR (\\w+) (\\d+)/)[2]", json!("42")),
        ("log.match(/nothing/)", json!(null)),
        ("log.match(/nothing/g)", json!(null)),
        (
            "'a-b-c'.replace('-', '+') + 'a-b-c'.replaceAll('-', '+')",
            json!("a+b-ca+b+c"),
        ),
        (
            "'john smith'.replace(/(\\w+) (\\w+)/, '$2 $1')",
            json!("smith john"),
        ),
        ("'a1b2'.replace(/\\d/g, '')", json!("ab")),
        ("'a, b;c'.split(/[,;]\\s*/)", json!(["a", "b", "c"])),
        ("' x '.trim().toUpperCase().padStart(3, '0')", json!("00X")),
        ("word.length", json!(9)),
        ("word.slice(5, 7)", json!("日本")),
        ("word.split('').reverse()[0]", json!("🎉")),
        ("word.indexOf('日')", json!(5)),
        ("word.at(-1) + word[0]", json!("🎉O")),
        ("'ab'.repeat(2) + 'x'.concat('y', 1)", json!("ababxy1")),
        ("'\\u00e9\\u{1F389}\\n'", json!("é🎉\n")),
        ("'a/b'.split('/').length / 2", json!(1)),
        ("/a\\/b/.test('a/b')", json!(true)),
        ("/^[\\w.]+$/.test('a.b_1')", json!(true)),
    ] {
        gives(text, &expected);
    }
}

#[test]
fn what_is_not_there_is_said_with_what_is() {
    fails(
        "team.member.map(m => m.id)",
        &[
            "`.map` cannot be called",
            "`team.member` is undefined",
            "members, total",
        ],
    );
    fails(
        "team.map(m => m.id)",
        &["`team` is an object", "members, total"],
    );
    fails("log.map(l => l)", &["`log` is text", ".split('\\n')"]);
    fails(
        "team.members.name.first",
        &[
            "`team.members.name` is undefined",
            "a list of 3",
            "id, level, name, tags",
        ],
    );
    fails(
        "team.members.reduce((s, m) => s + m.cost, 0)",
        &["`m.cost` is undefined", "?? 0"],
    );
    fails(
        "`hi ${team.owner}`",
        &["`team.owner` is undefined", "members, total"],
    );
    fails("nums.push(1)", &["cannot be changed", "[...list, x]"]);
    fails("nums.foo()", &["a list has no `.foo`", "filter"]);
    fails("log.foo()", &["a text has no `.foo`", "split"]);
    fails("Object.keys(nums)", &["takes an object"]);
    fails("[].reduce((a, b) => a)", &["needs a start"]);
    fails("JSON.parse('nope')", &["not JSON"]);
}

#[test]
fn what_the_language_has_not_is_said_with_what_to_write() {
    fails(
        "nums.map(n => { for (x of n) {} })",
        &["no `for`", "map, filter or reduce"],
    );
    fails("nums.reduce((a, n) => { a[n] = 1; return a }, {})", &["is"]);
    fails("x = 1", &["no assignment", "groupBy"]);
    fails("fin__expenses({id: 1})", &["called by a step"]);
    fails(
        "team.members.map(function (m) { return m })",
        &["as an arrow"],
    );
    fails("new Date()", &["no Date"]);
    fails("(x => x)(1)", &["can only be handed to a method"]);
    fails("[x => x]", &["can only be handed to a method"]);
    fails("/(?=a)b/.test('ab')", &["look-around"]);
    fails("1 +", &["missing at the end"]);
    fails("'abc", &["not closed"]);
    fails("`a ${1", &["not closed"]);
    fails("[1, 2", &["`]`"]);
    fails("a b", &["`b` is not expected"]);
    fails("", &["missing"]);
}

#[test]
fn the_names_an_expression_takes_from_outside_are_known_before_it_runs() {
    let uses = |text: &str| {
        let names: Vec<String> = parse(text)
            .unwrap()
            .uses
            .iter()
            .map(ToString::to_string)
            .collect();
        names.join(" ")
    };
    assert_eq!(uses("a.map(x => x.b + c)"), "a c");
    assert_eq!(uses("a.map(({b, c: d}) => b + d + c)"), "a c");
    assert_eq!(
        uses("const a = b; return a.map(([x, y]) => x + y + z)"),
        "b z"
    );
    assert_eq!(uses("`${a} ${`${b}`}` + {c, d: e}.c"), "a b c e");
    assert_eq!(uses("a.map(x => x) + x"), "a x");
    assert_eq!(uses("Math.max(1) + JSON.stringify(a)"), "a");
}

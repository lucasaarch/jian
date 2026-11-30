//! No expression costs more than it may, whoever wrote it: the ways known to make one explode, and
//! thousands made at random.

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use super::PlanError;
use super::eval::{Eval, Names};
use super::kept::{KEPT_BYTES, Kept, RUN_CALLS};
use super::meter::{BYTES, CPU, FUEL, Meter};
use super::parse::parse;
use super::shape::shape;
use super::value::{MAX_DEPTH, Val};

/// Over every limit of computing time there is, on a slow and busy machine.
const SOON: Duration = Duration::from_secs(20);

fn with(name: &str, value: Val) -> Names {
    BTreeMap::from([(Arc::from(name), value)])
}

fn run_in(names: &Names, text: &str) -> Result<Val, PlanError> {
    let parsed = parse(text)?;
    Meter::default().timed(|meter| Eval::new(meter, names).eval(&parsed.expr))
}

fn run(text: &str) -> Result<Val, PlanError> {
    run_in(&Names::new(), text)
}

/// Evaluates on a stack of the size the gateway's threads have, half used already.
fn on_a_worker<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> T {
    std::thread::Builder::new()
        .stack_size(1024 * 1024)
        .spawn(work)
        .unwrap()
        .join()
        .unwrap()
}

fn is_budget(result: &Result<Val, PlanError>) -> bool {
    matches!(result, Err(PlanError::Budget(_)))
}

#[test]
fn what_explodes_is_stopped_by_its_budget() {
    let started = Instant::now();
    for text in [
        // Work.
        "Array.from({length: 100000}, (_, i) => i).map(a => Array.from({length: 100000}, (_, b) => a + b).length)",
        // Text that doubles.
        "Array.from({length: 99}, (_, i) => i).reduce((s, _) => s + s, 'x')",
        "'x'.repeat(1e12)",
        "'x'.repeat(1000000).repeat(1000)",
        "'x'.padStart(1e15)",
        "'a'.repeat(10000).replaceAll('a', 'b'.repeat(10000))",
        "'a'.repeat(1000).replace(/a/g, 'b'.repeat(10000))",
        "'ab'.repeat(50).replace(/(.*)/, '$1$1$1$1$1$1$1$1'.repeat(30000))",
        "Array.from({length: 1000}, () => 'x'.repeat(10000)).join('')",
        // Lists that double, or are huge at once.
        "Array.from({length: 99}, (_, i) => i).reduce((l, _) => [...l, ...l], [1])",
        "Array.from({length: 99}, (_, i) => i).reduce((l, _) => l.concat(l), [1])",
        "Array.from({length: 1e15}, (_, i) => i)",
        "Array.from({length: 100000}, () => Array.from({length: 1000}, () => 1))",
        // Values that share their parts: little to hold, endless to write out.
        "JSON.stringify(Array.from({length: 60}, (_, i) => i).reduce((l, _) => [l, l], [1]))",
        "`${Array.from({length: 60}, (_, i) => i).reduce((l, _) => ({a: l, b: l}), {})}`",
        "Array.from({length: 60}, (_, i) => i).reduce((l, _) => [l, l], [1]).flat(1e9).flat(8).flat(8).flat(8).flat(8)",
        // Nesting past what can be dropped.
        "Array.from({length: 100000}, (_, i) => i).reduce((l, _) => [l], [])",
        "Array.from({length: 100000}, (_, i) => i).reduce((l, _) => ({l}), {})",
        // A key as long as text can be, over and over.
        "Object.groupBy(Array.from({length: 100000}, (_, i) => i), i => 'k'.repeat(1000) + i)",
        "Array.from({length: 2000}, (_, i) => i).reduce((o, i) => ({...o, [i]: 1}), {})",
        "JSON.parse('[' + '0,'.repeat(400000) + '0]')",
        "JSON.parse('['.repeat(120) + ']'.repeat(120))",
    ] {
        let result = on_a_worker(move || run(text));
        assert!(is_budget(&result), "{text}: {result:.200?}");
    }
    assert!(started.elapsed() < SOON * 3, "{:?}", started.elapsed());
}

#[test]
fn an_expression_too_deep_to_read_is_refused_before_it_overflows_anything() {
    for text in [
        "(".repeat(30_000) + "1" + &")".repeat(30_000),
        "[".repeat(30_000) + &"]".repeat(30_000),
        "{a:".repeat(20_000),
        "!".repeat(60_000) + "1",
        "-".to_owned() + &"(-".repeat(20_000),
        "1".to_owned() + &"+1".repeat(30_000),
        "a".to_owned() + &".b".repeat(30_000),
        "a".to_owned() + &"[0]".repeat(20_000),
        "a".to_owned() + &".map(x => x)".repeat(5_000),
        "a.map(x => ".repeat(5_000),
        "`${".repeat(20_000),
        "typeof ".repeat(8_000),
        "1 ? ".repeat(15_000),
        "const a = 1;".repeat(5_000) + "return " + &"[".repeat(9_000),
    ] {
        let start: String = text.chars().take(20).collect();
        let result = on_a_worker(move || parse(&text).map(|_| ()));
        assert!(matches!(result, Err(PlanError::Syntax(_))), "{start}");
    }
    // As deep as may be is evaluated and dropped on the same stack.
    let deep = "[".repeat(60) + &"]".repeat(60);
    assert!(on_a_worker(move || run(&deep).map(drop)).is_ok());
    let nested = "[1].map(a => ".repeat(20) + "1" + &")".repeat(20);
    assert!(on_a_worker(move || run(&nested).map(drop)).is_ok());
}

#[test]
fn a_function_is_never_a_value_so_nothing_can_call_itself() {
    for text in [
        "(f => f(f))(f => f(f))",
        "const f = x => x; return f(1)",
        "[1].map(f => f(f))",
        "{f: x => x}",
        "[x => x][0](1)",
        "Object.assign({}, x => x)",
        "[1].reduce((a, b) => a, x => x)",
    ] {
        assert!(run(text).is_err(), "{text}");
    }
}

#[test]
fn a_regular_expression_cannot_blow_up() {
    let started = Instant::now();
    for text in [
        "/(a+)+$/.test('a'.repeat(16000) + 'b')",
        "/(a|a)*b/.test('a'.repeat(16000))",
        "/(a|aa)+$/.test('a'.repeat(16000) + 'b')",
        "/(.*)*x/.test('a'.repeat(16000))",
        "'a'.repeat(16000).replace(/a*b|a/g, 'x').length",
        "'a'.repeat(16000).split(/a*b|a/).length",
        "'a'.repeat(16000).match(/(a*)*b|a/g).length",
        "'a'.repeat(16000).matchAll(/(a{1,60}){1,9}b|a/g).length",
        "/[ab]{0,40}[cd]{0,40}x[ef]{0,40}/i.test('acde'.repeat(4000))",
        "Array.from({length: 1000}, () => 'a'.repeat(16000)).filter(t => /(a{1,60}){1,9}b/.test(t)).length",
    ] {
        let one = Instant::now();
        // A shorter time than a plan has, so that the test ends soon: it is the stopping that counts.
        let parsed = parse(text).unwrap();
        let names = Names::new();
        let _ = Meter::new(FUEL, BYTES, Duration::from_millis(300))
            .timed(|meter| Eval::new(meter, &names).eval(&parsed.expr));
        assert!(one.elapsed() < SOON, "{text}: {:?}", one.elapsed());
    }
    // Reading one costs too, so there is an end to how many an expression and a step have.
    let many = |count: usize| vec!["/\\p{L}/.test('a')"; count].join(" && ");
    assert!(run(&many(8)).is_ok());
    assert!(matches!(run(&many(9)), Err(PlanError::Syntax(_))));
    for text in ["/(a{99}){99}/", "/((a{50}){50}){50}/", "/\\p{L}{200}/"] {
        assert!(matches!(run(text), Err(PlanError::Syntax(_))), "{text}");
    }
    assert!(run("/a/.test('a'.repeat(17000))").is_err());
    assert!(started.elapsed() < SOON * 4);
}

#[test]
fn an_order_that_contradicts_itself_sorts_without_a_panic() {
    for compare in [
        "(a, b) => 1",
        "(a, b) => -1",
        "(a, b) => a % 3 - b % 2",
        "(a, b) => null",
    ] {
        let text = format!(
            "Array.from({{length: 5000}}, (_, i) => i * 7919 % 5003).sort({compare}).length"
        );
        assert_eq!(run(&text).unwrap().json(), json!(5000), "{compare}");
    }
    let mixed = with(
        "l",
        Val::from_json(json!([3, "a", null, {}, [], true, "2", 1])).unwrap(),
    );
    assert!(run_in(&mixed, "l.sort()").is_ok());
}

#[test]
fn a_smaller_budget_is_never_passed() {
    for (fuel, bytes) in [(0, 0), (10, 1_000), (1_000, 100), (100_000, 100_000)] {
        let parsed = parse("Array.from({length: 5000}, (_, i) => 'x'.repeat(100) + i)").unwrap();
        let names = Names::new();
        let result =
            Meter::new(fuel, bytes, CPU).timed(|meter| Eval::new(meter, &names).eval(&parsed.expr));
        assert!(is_budget(&result), "{fuel} {bytes}");
    }
    let parsed = parse("Array.from({length: 90000}, (_, i) => i).map(i => i * 2).length").unwrap();
    let names = Names::new();
    let result = Meter::new(FUEL, BYTES, Duration::ZERO)
        .timed(|meter| Eval::new(meter, &names).eval(&parsed.expr));
    assert_eq!(result.unwrap_err(), PlanError::Budget("computing time"));
}

/// Memory ends by its own count: this much text takes a small part of the work there is for it.
#[test]
fn what_is_asked_for_in_memory_is_counted_by_itself() {
    let result = run("Array.from({length: 60}, (_, i) => 'x'.repeat(700000) + i).length");
    assert_eq!(result.unwrap_err(), PlanError::Budget("memory"));
}

#[test]
fn json_that_is_too_much_is_refused_and_not_held() {
    assert!(is_budget(&Val::from_json(json!(vec![0; 200_001]))));
    let mut deep = json!(1);
    for _ in 0..=MAX_DEPTH {
        deep = json!([deep]);
    }
    assert!(is_budget(&Val::from_json(deep)));
}

#[test]
fn what_a_run_keeps_stays_within_its_room_and_the_oldest_goes_first() {
    let mut kept = Kept::default();
    for number in 0..200 {
        kept.put(&format!("n{number}"), Val::text(&"x".repeat(400_000)))
            .unwrap();
        assert!(kept.bytes() <= KEPT_BYTES);
    }
    let names = kept.names();
    assert!(names.contains_key("n199") && !names.contains_key("n0"));
    // The same name again takes the place of the first, and is counted once.
    let before = kept.bytes();
    kept.put("n199", Val::text(&"y".repeat(400_000))).unwrap();
    assert_eq!(kept.bytes(), before);
    // What stands for more than it holds is weighed by what it stands for.
    let doubled =
        run("Array.from({length: 40}, (_, i) => i).reduce((l, _) => [l, l], [1])").unwrap();
    assert!(kept.put("doubled", doubled).is_err());
    for _ in 0..RUN_CALLS + 5 {
        kept.called();
    }
    assert_eq!(kept.calls_left(), 0);
}

#[test]
fn a_shape_is_short_whatever_the_value() {
    let wide: serde_json::Map<String, Value> = (0..5_000)
        .map(|n| (format!("{}{n}", "k".repeat(500)), json!("v".repeat(500))))
        .collect();
    let doubled =
        run("Array.from({length: 60}, (_, i) => i).reduce((l, _) => [l, l], [1])").unwrap();
    for value in [
        Val::from_json(json!(vec![wide.clone(); 3])).unwrap(),
        Val::text(&"é\u{0}\u{202e}".repeat(50_000)),
        doubled,
        Val::Undef,
    ] {
        let text = shape(&value, 800);
        assert!(text.len() < 2_500, "{}", text.len());
    }
}

/// A generator that gives the same programs on every machine.
struct Dice(u64);

impl Dice {
    fn roll(&mut self, sides: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % sides as u64) as usize
    }

    fn one<'t>(&mut self, of: &[&'t str]) -> &'t str {
        of[self.roll(of.len())]
    }

    fn expr(&mut self, depth: usize) -> String {
        if depth == 0 {
            return self
                .one(&[
                    "1",
                    "0",
                    "-1",
                    "1e15",
                    "''",
                    "'x'",
                    "'é🎉'",
                    "a",
                    "a.l",
                    "a.o",
                    "a.t",
                    "x",
                    "y",
                    "null",
                    "undefined",
                    "true",
                    "[]",
                    "{}",
                    "a.missing",
                    "a.l[0]",
                    "1e-9",
                ])
                .to_owned();
        }
        let mut sub = || self.expr(depth - 1);
        let (one, two, three) = (sub(), sub(), sub());
        match self.roll(16) {
            0 => format!(
                "({one} {} {two})",
                self.one(&["+", "-", "*", "/", "%", "==", "===", "<", "&&", "||", "??"])
            ),
            1 => format!("[{one}, ...a.l, {two}]"),
            2 => format!("({{k: {one}, ...a.o, [{two}]: 1}})"),
            3 => format!("({one} ? {two} : {three})"),
            4 => format!("`${{{one}}} and ${{{two}}}`"),
            5 | 6 => {
                let method = self.one(&[
                    "map", "filter", "find", "some", "flatMap", "sort", "every", "findLast",
                ]);
                format!("({one}).{method}((x, y) => {two})")
            }
            7 => format!("({one}).reduce((x, y) => {two}, {three})"),
            8 => {
                let method = self.one(&[
                    "slice",
                    "concat",
                    "join",
                    "includes",
                    "indexOf",
                    "at",
                    "flat",
                    "split",
                    "repeat",
                    "padEnd",
                    "replaceAll",
                    "startsWith",
                    "reverse",
                    "entries",
                    "toSorted",
                    "trim",
                    "toUpperCase",
                    "toFixed",
                    "nope",
                ]);
                format!("({one}).{method}({two}, {three})")
            }
            9 => format!("Array.from({{length: {one}}}, (x, y) => {two})"),
            10 => format!("Object.groupBy({one}, (x, y) => {two})"),
            11 => format!(
                "{}({one})",
                self.one(&[
                    "JSON.stringify",
                    "JSON.parse",
                    "Object.keys",
                    "Object.entries",
                    "Object.fromEntries",
                    "Number",
                    "String",
                    "Math.max",
                    "parseInt"
                ])
            ),
            12 => format!("({one})[{two}]"),
            13 => format!("({one})?.k?.[{two}]"),
            14 => format!(
                "({one}).replace(/{}/g, {two})",
                self.one(&["a", "(x*)*", "é", "$", "^", "\\\\b", "[^x]", ".*"])
            ),
            _ => format!("[1, 2].map(x => {{ const y = {one}; return {two}; }})"),
        }
    }
}

fn data() -> Names {
    with(
        "a",
        Val::from_json(json!({
            "l": [1, "two", null, { "k": [1, 2, 3] }, [[]], 2.5, "é🎉"],
            "o": { "k": { "k": "deep" }, "1": 1 },
            "t": "line one\nline two\n日本"
        }))
        .unwrap(),
    )
}

/// Whatever is written, reading and evaluating it ends soon, in a value or in words, and what it
/// gives can be let go of.
#[test]
fn programs_made_at_random_stay_within_every_budget() {
    let ended = on_a_worker(|| {
        let names = data();
        let mut dice = Dice(0x9E37_79B9_7F4A_7C15);
        let (mut gave, mut refused) = (0, 0);
        let started = Instant::now();
        for round in 0..6_000 {
            let text = dice.expr(1 + round % 5);
            let mut meter = Meter::new(200_000, 4_000_000, CPU);
            let Ok(parsed) = parse(&text) else {
                refused += 1;
                continue;
            };
            let one = Instant::now();
            let result = meter.timed(|meter| Eval::new(meter, &names).eval(&parsed.expr));
            assert!(one.elapsed() < SOON, "{text}");
            match result {
                Ok(value) => {
                    gave += 1;
                    assert!(value.depth() <= MAX_DEPTH, "{text}");
                    assert!(shape(&value, 200).len() < 2_000, "{text}");
                }
                Err(error) => {
                    refused += 1;
                    assert!(error.to_string().len() < 4_000, "{text}: {error}");
                }
            }
            assert!(started.elapsed() < SOON * 10);
        }
        (gave, refused)
    });
    // Both ends are reached, so the programs are neither all nonsense nor all harmless.
    assert!(ended.0 > 500 && ended.1 > 500, "{ended:?}");
}

/// Text that is not a program at all: pieces of programs in any order, cut anywhere.
#[test]
fn nonsense_never_panics() {
    on_a_worker(|| {
        let names = data();
        let mut dice = Dice(42);
        let pieces = [
            "(",
            ")",
            "[",
            "]",
            "{",
            "}",
            "`",
            "${",
            "'",
            "\"",
            "/",
            "\\",
            "=>",
            "?.",
            "...",
            "a",
            "x",
            ".map",
            ".",
            ",",
            ":",
            ";",
            "?",
            "1",
            "1e999",
            "0x1F",
            "const ",
            "return ",
            "new Set",
            "Math.",
            "é",
            "🎉",
            "\u{0}",
            "\n",
            "//",
            "+",
            "-",
            "!",
            "\\u{110000}",
            "\\uD800",
            "$$",
            "=",
            "typeof ",
            "await ",
            "async ",
            "JSON",
            "Object.",
            "groupBy",
            "1_",
            "..",
            "\u{feff}",
        ];
        for _ in 0..30_000 {
            let long = dice.roll(24);
            let text: String = (0..long).map(|_| dice.one(&pieces)).collect();
            if let Ok(parsed) = parse(&text) {
                let mut meter = Meter::new(20_000, 1_000_000, CPU);
                let _ = meter.timed(|meter| Eval::new(meter, &names).eval(&parsed.expr));
            }
        }
    });
}

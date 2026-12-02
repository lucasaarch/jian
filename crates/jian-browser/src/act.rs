//! What an agent does in a page besides reading it: what there is to press and to write in, and
//! pressing and writing.
//!
//! What there is is listed with a number each, which names the element itself and not where it was:
//! one that is gone is said to be gone, and is never another that took its place. A click and a key
//! are the engine's own, as a hand's are, where it has them ([`crate::Session::input`]); elsewhere
//! the page's script makes them.
//!
//! Some things are the person's alone, whatever was asked and whoever asked it ([`refused`]). It is
//! logic and no model is asked, as the guard rail of the runs is.

use std::fmt::Write as _;
use std::sync::LazyLock;
use std::time::Duration;

use regex::Regex;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::read::{self, Evaluates};
use crate::{BrowserError, Page, Session};

/// The most of what there is that is listed: a page has thousands, and a model reads each.
const LISTED: usize = 80;
/// How long a click or a key takes to begin doing anything.
const BEGINS: Duration = Duration::from_millis(250);
/// The longest text written at once.
pub const MAX_TYPED_CHARS: usize = 20_000;

/// A click or a key, as the engine makes one.
#[derive(Clone, Debug, PartialEq)]
pub enum Input {
    /// At a point of the window, in CSS pixels.
    Click {
        /// From its left.
        x: f64,
        /// From its top.
        y: f64,
    },
    /// The agent's pointer alone, at a point of the window: the page's script does the rest.
    Point {
        /// From its left.
        x: f64,
        /// From its top.
        y: f64,
        /// Whether it presses there.
        press: bool,
    },
    /// Text, where the page has the focus.
    Text(String),
    /// A key, where the page has the focus.
    Key(Key),
}

/// The keys that may be pressed alone. What is written is written as text.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
#[allow(missing_docs, reason = "each is the key it is called")]
pub enum Key {
    Enter,
    Escape,
    Tab,
    Backspace,
    Space,
    Up,
    Down,
    Left,
    Right,
}

impl Key {
    /// What a page's scripts call it.
    #[must_use]
    pub fn name(self) -> &'static str {
        match self {
            Self::Enter => "Enter",
            Self::Escape => "Escape",
            Self::Tab => "Tab",
            Self::Backspace => "Backspace",
            Self::Space => " ",
            Self::Up => "ArrowUp",
            Self::Down => "ArrowDown",
            Self::Left => "ArrowLeft",
            Self::Right => "ArrowRight",
        }
    }
}

impl Key {
    fn told(self) -> &'static str {
        match self {
            Self::Space => "Space",
            other => other.name().trim_start_matches("Arrow"),
        }
    }
}

/// One thing to do.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(tag = "action", rename_all = "lowercase")]
pub enum Act {
    /// Presses what has that number.
    Click {
        /// Its number, of the last list.
        on: u32,
    },
    /// Writes in what has that number, in place of what it says.
    Type {
        /// Its number, of the last list.
        on: u32,
        /// What it will say.
        text: String,
        /// Presses Enter after it.
        #[serde(default)]
        submit: bool,
    },
    /// Chooses one of the options of what has that number.
    Select {
        /// Its number, of the last list.
        on: u32,
        /// The option, as the list calls it.
        text: String,
    },
    /// Presses a key.
    Press {
        /// Which.
        key: Key,
    },
    /// Moves the page, or what has that number, by screens: down, and up when it is less than 0.
    Scroll {
        /// What scrolls; the page when there is none.
        #[serde(default)]
        on: Option<u32>,
        /// How many screens.
        screens: f64,
    },
    /// To where it was before.
    Back,
    /// To where it was before that.
    Forward,
}

/// What there is on a page to press and to write in.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Look {
    /// Where it is.
    pub page: Page,
    /// Each in a line, with its number first.
    pub list: String,
}

#[derive(Deserialize)]
struct Seen {
    n: u32,
    kind: String,
    label: String,
    value: Option<String>,
    options: Option<Vec<String>>,
    state: Option<String>,
}

#[derive(Deserialize)]
struct Listed {
    items: Vec<Seen>,
    more: u32,
    above: bool,
    below: bool,
}

/// What it is an element is known by, for what is done to it.
#[derive(Deserialize)]
struct Found {
    x: f64,
    y: f64,
    kind: String,
    label: String,
    /// Whether what is written in it is a password, a code or a card.
    secret: bool,
    /// What the form it is in would press on Enter.
    submits: Option<String>,
    /// Whether a click there lands on it, and on nothing that covers it.
    covered: bool,
}

/// What the scripts below share: the elements that were listed, in the order of their numbers, and
/// how one is looked at. In a world of its own where the engine has one.
const SHARED: &str = r"
var J=window.__jian||(window.__jian={seen:[]});
var text=function(s){return (s||'').replace(/\s+/g,' ').trim().slice(0,80)};
var label=function(e){
  var by=e.getAttribute('aria-labelledby');
  var named=by&&by.split(/\s+/).map(function(id){var n=e.ownerDocument.getElementById(id);return n?n.innerText||n.textContent:''}).join(' ');
  var own=e.labels&&e.labels.length?Array.prototype.map.call(e.labels,function(l){return l.innerText}).join(' '):'';
  var button=e.tagName==='INPUT'&&/^(submit|button|reset)$/.test(e.type);
  var img=e.querySelector&&e.querySelector('img[alt],svg title,[aria-label]');
  return text(e.getAttribute('aria-label'))||text(named)||text(own)||(button&&text(e.value))
    ||text(e.getAttribute('placeholder'))||(/^(INPUT|SELECT|TEXTAREA)$/.test(e.tagName)?'':text(e.innerText))
    ||text(e.getAttribute('title'))||text(e.getAttribute('alt'))
    ||text(img&&(img.getAttribute('alt')||img.getAttribute('aria-label')||img.textContent))||text(e.getAttribute('name'));
};
var kind=function(e){
  var t=e.tagName,r=e.getAttribute('role');
  if(t==='SELECT')return 'select';
  if(t==='TEXTAREA'||e.isContentEditable)return 'textbox';
  if(t==='INPUT'){
    if(/^(checkbox|radio|file|range|color)$/.test(e.type))return e.type;
    if(/^(submit|button|reset|image)$/.test(e.type))return 'button';
    return e.type==='password'?'password':'textbox';
  }
  if(r)return r;
  if(t==='A')return 'link';
  return 'button';
};
var offset=function(e){
  var x=0,y=0,v=e.ownerDocument.defaultView;
  while(v&&v!==window&&v.frameElement){
    var b=v.frameElement.getBoundingClientRect();
    x+=b.left+v.frameElement.clientLeft;y+=b.top+v.frameElement.clientTop;v=v.parent;
  }
  return [x,y];
};
var secret=function(e){
  var a=(e.getAttribute('autocomplete')||'').toLowerCase();
  var s=[e.name,e.id,e.getAttribute('placeholder'),label(e)].join(' ');
  return e.type==='password'||/\b(cc-|one-time-code|current-password|new-password)/.test(a)
    ||/\b(card ?number|cardnumber|cvv|cvc|cvn|security code|one.?time (code|password)|otp|2fa|verification code|passcode|senha|n[uú]mero do cart[aã]o|c[oó]digo de (seguran[cç]a|verifica[cç][aã]o)|contrase[nñ]a)\b/i.test(s);
};
var submits=function(e){
  var f=e.form||(e.closest&&e.closest('form'));if(!f)return null;
  var b=Array.prototype.find.call(f.elements,function(c){return (c.type==='submit'||c.type==='image')&&!c.disabled});
  return b?label(b):'';
};
";

const LOOK: &str = r"
var all=[],LIMIT=6000,walked=0;
var asks='a[href],button,input:not([type=hidden]),select,textarea,summary,[contenteditable=\'\'],[contenteditable=true],[contenteditable=plaintext-only],[onclick],[role=button],[role=link],[role=checkbox],[role=radio],[role=switch],[role=tab],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[role=combobox],[role=textbox],[role=searchbox],[role=slider],[role=treeitem]';
var walk=function(root,dx,dy,top){
  var nodes=root.querySelectorAll('*');
  for(var i=0;i<nodes.length&&walked<LIMIT;i++){
    walked++;var e=nodes[i];
    if(e.shadowRoot)walk(e.shadowRoot,dx,dy,top);
    if(e.tagName==='IFRAME'){try{var d=e.contentDocument;if(d){var b=e.getBoundingClientRect();walk(d,dx+b.left+e.clientLeft,dy+b.top+e.clientTop,false)}}catch(_){}continue}
    var asked=e.matches(asks),s=null;
    if(!asked){
      if(!(e instanceof e.ownerDocument.defaultView.HTMLElement))continue;
      s=getComputedStyle(e);
      // What a script made into a button, which says so only by the pointer: the outermost of them.
      if(s.cursor!=='pointer'||(e.parentElement&&getComputedStyle(e.parentElement).cursor==='pointer'))continue;
    }
    var r=e.getBoundingClientRect();
    if(r.width<2||r.height<2)continue;
    s=s||getComputedStyle(e);
    if(s.visibility==='hidden'||s.display==='none'||s.pointerEvents==='none')continue;
    var y=r.top+dy,x=r.left+dx;
    all.push({e:e,seen:y+r.height>0&&y<innerHeight&&x+r.width>0&&x<innerWidth});
  }
};
walk(document,0,0,true);
var words=FIND.toLowerCase();
var fit=all.map(function(a){a.label=label(a.e);return a}).filter(function(a){
  return (a.label||!/^(button|link)$/.test(kind(a.e)))&&(!words||(a.label+' '+kind(a.e)).toLowerCase().indexOf(words)>=0)});
// What is in sight comes first, each part in the order of the page.
var order=fit.filter(function(a){return a.seen}).concat(fit.filter(function(a){return !a.seen}));
var items=order.slice(0,MOST).map(function(a){
  var e=a.e,n=J.seen.indexOf(e);if(n<0)n=J.seen.push(e)-1;
  var k=kind(e),hid=secret(e),state=[];
  if(e.disabled||e.getAttribute('aria-disabled')==='true')state.push('disabled');
  if(e.checked||e.getAttribute('aria-checked')==='true')state.push('checked');
  if(e.getAttribute('aria-selected')==='true')state.push('selected');
  if(e.getAttribute('aria-expanded'))state.push(e.getAttribute('aria-expanded')==='true'?'open':'closed');
  var v=k==='select'?(e.selectedOptions[0]?e.selectedOptions[0].text:''):k==='textbox'||k==='password'||k==='range'?(e.isContentEditable?e.innerText:e.value):null;
  if(hid&&v)v='(hidden)';
  return {n:n+1,kind:k,label:a.label,value:v?text(v):null,state:state.join(', ')||null,
    options:k==='select'?Array.prototype.slice.call(e.options,0,20).map(function(o){return text(o.text)}):null};
});
return {items:items,more:order.length-items.length,above:scrollY>4,
  below:scrollY+innerHeight<document.documentElement.scrollHeight-4};
";

/// Nothing when the element is gone.
const FIND_ONE: &str = r"
var e=J.seen[N-1];if(!e||!e.isConnected||!e.ownerDocument.defaultView)return null;
e.scrollIntoView({block:'center',inline:'center',behavior:'instant'});
var r=e.getBoundingClientRect(),o=offset(e),x=r.left+r.width/2,y=r.top+r.height/2;
// A link of two lines is not where its box is.
var rs=e.getClientRects();if(rs.length>1){x=rs[0].left+rs[0].width/2;y=rs[0].top+rs[0].height/2}
var at=e.getRootNode().elementFromPoint?e.getRootNode().elementFromPoint(x,y):null;
var hit=!at||at===e||e.contains(at)||at.contains(e)||(at.closest&&at.closest('label')&&at.closest('label').control===e);
return {x:x+o[0],y:y+o[1],kind:kind(e),label:label(e),secret:secret(e),submits:submits(e),covered:!hit};
";

fn script(body: &str, params: &[(&str, Value)]) -> String {
    let mut out = String::from("(function(){");
    for (name, value) in params {
        let _ = write!(out, "var {name}={value};");
    }
    out.push_str(SHARED);
    out.push_str(body);
    out.push_str("})()");
    out
}

fn bad(why: impl Into<String>) -> BrowserError {
    BrowserError::Refused(why.into())
}

/// What there is to press and to write in, at most 80 of it; of what has `find` in it, when it is
/// given.
///
/// # Errors
/// What the engine says.
pub async fn look(page: &dyn Evaluates, find: &str) -> Result<Look, BrowserError> {
    let params = [("FIND", json!(find.trim())), ("MOST", json!(LISTED))];
    let said = page.evaluate(&script(LOOK, &params)).await?;
    let found: Listed =
        serde_json::from_value(said).map_err(|e| BrowserError::Unsupported(e.to_string()))?;
    Ok(Look {
        page: read::page(page).await?,
        list: told(&found, find),
    })
}

fn told(found: &Listed, find: &str) -> String {
    let mut out = String::new();
    for Seen {
        n,
        kind,
        label,
        value,
        options,
        state,
    } in &found.items
    {
        let _ = write!(out, "[{n}] {kind}");
        if !label.is_empty() {
            let _ = write!(out, " {label:?}");
        }
        if let Some(value) = value {
            let _ = write!(out, " = {value:?}");
        }
        if let Some(options) = options {
            let _ = write!(out, " of {}", options.join(" | "));
        }
        if let Some(state) = state {
            let _ = write!(out, " ({state})");
        }
        out.push('\n');
    }
    if found.items.is_empty() {
        out.push_str(if find.trim().is_empty() {
            "There is nothing to press or write in.\n"
        } else {
            "Nothing here has that in it.\n"
        });
    }
    if found.more > 0 {
        let _ = writeln!(out, "And {} more: look for one by a word.", found.more);
    }
    match (found.above, found.below) {
        (true, true) => out.push_str("The page goes on above and below.\n"),
        (true, false) => out.push_str("The page goes on above.\n"),
        (false, true) => out.push_str("The page goes on below.\n"),
        (false, false) => {}
    }
    out
}

#[allow(clippy::expect_used, reason = "constant patterns, built by a test")]
static SPENDS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?ix)
        \b(?:pay|pay\s+now|pay\s+with\s.*|pay\s+[$€£R\d].*|buy|buy\s+now|buy\s+it\s+now|purchase|donate|withdraw)\b
        | \b(?:place|submit|complete|confirm|finish)\s+(?:your\s+|my\s+|the\s+)?(?:order|purchase|payment|transfer|donation|booking)
        | \b(?:send|transfer)\s+(?:money|funds|\$|€|£)
        | \bplace\s+(?:a\s+)?bid\b
        | \b(?:pagar|comprar|doar|donar|transferir|sacar)\b
        | \b(?:finalizar|confirmar|concluir|realizar|efetuar)\s+(?:a\s+|o\s+|la\s+|el\s+|sua\s+|seu\s+)?(?:compra|pedido|pagamento|pago|transfer\w+|doa\S+|reserva)",
    )
    .expect("a constant pattern")
});

#[allow(clippy::expect_used, reason = "constant patterns, built by a test")]
static DESTROYS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?ix)
        \b(?:delete|remove|close|deactivate|destroy|terminate|erase)\s+(?:my\s+|your\s+|this\s+|the\s+)?
          (?:account|repository|repo|project|organi[sz]ation|workspace|team|database|server|domain)\b
        | \b(?:excluir|apagar|deletar|encerrar|desativar|eliminar|cerrar|borrar)\s+(?:a\s+|o\s+|la\s+|el\s+|minha\s+|meu\s+|esta\s+|este\s+|mi\s+|sua\s+|seu\s+)?
          (?:conta|cuenta|reposit\S+|projeto|proyecto|organiza\S+|banco|base\s+de\s+datos|servidor)\b
        | \bi\s+understand\b.*\bdelete\b",
    )
    .expect("a constant pattern")
});

/// Why a press is the person's to make, by what it says.
#[must_use]
pub fn refused(label: &str) -> Option<&'static str> {
    if SPENDS.is_match(label) {
        Some("it may spend or move money")
    } else if DESTROYS.is_match(label) {
        Some("it may delete something that does not come back")
    } else {
        None
    }
}

/// What to do about it is the same for each.
const THEIRS: &str = "that is the person's to do. Say what is left to do and leave it to them";

fn allowed(label: &str) -> Result<(), BrowserError> {
    refused(label).map_or(Ok(()), |why| {
        Err(bad(format!(
            "{label:?} was not pressed: {why}, and {THEIRS}."
        )))
    })
}

async fn find(page: &dyn Evaluates, on: u32) -> Result<Found, BrowserError> {
    let said = page
        .evaluate(&script(FIND_ONE, &[("N", json!(on))]))
        .await?;
    if said.is_null() {
        return Err(bad(format!(
            "There is no [{on}] on the page now: look at it again."
        )));
    }
    serde_json::from_value(said).map_err(|e| BrowserError::Unsupported(e.to_string()))
}

/// What is done in the page by its own script.
async fn run(
    page: &dyn Evaluates,
    on: u32,
    body: &str,
    more: &[(&str, Value)],
) -> Result<Value, BrowserError> {
    let mut params = vec![("N", json!(on))];
    params.extend_from_slice(more);
    let body = format!("var e=J.seen[N-1];if(!e||!e.isConnected)return null;{body}");
    page.evaluate(&script(&body, &params)).await
}

/// Does `act`, waits for what comes of it, and says what there is then.
///
/// # Errors
/// [`BrowserError::Refused`] for what is not done and why, and what the engine says.
pub async fn act(session: &mut dyn Session, act: &Act) -> Result<Look, BrowserError> {
    let done = done(session, act).await;
    let told = session.rest().await;
    let (did, mut seen) = done?;
    seen.list.insert_str(0, &format!("{did}.\n"));
    if let Some(told) = told {
        let _ = writeln!(seen.list, "{told}");
    }
    Ok(seen)
}

/// What was done, as it is told, and what there is after it.
async fn done(session: &mut dyn Session, act: &Act) -> Result<(String, Look), BrowserError> {
    let did = match act {
        Act::Click { on } => {
            let found = find(session.evaluates(), *on).await?;
            match &*found.kind {
                "select" => return Err(bad(format!("[{on}] is chosen from: use select."))),
                "file" => return Err(bad(format!("A file is chosen by the person: {THEIRS}."))),
                _ => {}
            }
            allowed(&found.label)?;
            click(session, *on, &found).await?;
            format!("Pressed {:?}", found.label)
        }
        Act::Type { on, text, submit } => {
            let label = write(session, *on, text, *submit).await?;
            format!("Wrote in {label:?}")
        }
        Act::Select { on, text } => {
            let label = select(session, *on, text).await?;
            format!("Chose {text:?} in {label:?}")
        }
        Act::Press { key } => {
            press(session, *key).await?;
            format!("Pressed the {} key", key.told())
        }
        Act::Scroll { on, screens } => {
            let screens = screens.clamp(-20.0, 20.0);
            let scrolls = "var e=N?J.seen[N-1]:null;\
                while(e&&!(e.scrollHeight>e.clientHeight+4&&/auto|scroll/.test(getComputedStyle(e).overflowY)))e=e.parentElement;";
            let at = "if(!e)return [innerWidth/2,innerHeight/2];var r=e.getBoundingClientRect(),o=offset(e);\
                return [r.left+o[0]+r.width/2,r.top+o[1]+r.height/2]";
            let by =
                "(e||window).scrollBy({top:BY*innerHeight*0.85,behavior:'instant'});return true";
            let params = [("N", json!(on.unwrap_or(0))), ("BY", json!(screens))];
            let at = script(&format!("{scrolls}{at}"), &params);
            let at = session.evaluates().evaluate(&at).await?;
            if let (Some(x), Some(y)) = (at[0].as_f64(), at[1].as_f64()) {
                points(session, x, y, false).await?;
            }
            let by = script(&format!("{scrolls}{by}"), &params);
            session.evaluates().evaluate(&by).await?;
            "Scrolled".to_owned()
        }
        Act::Back | Act::Forward => {
            let by = if *act == Act::Back { "back" } else { "forward" };
            let body = format!("(function(){{history.{by}();return true}})()");
            session.evaluates().evaluate(&body).await?;
            format!("Went {by}")
        }
    };
    tokio::time::sleep(BEGINS).await;
    // Where a press opened a page of its own, that is where it goes on.
    session.follow().await?;
    read::settle(session.evaluates()).await?;
    Ok((did, look(session.evaluates(), "").await?))
}

/// Shows where something is done that no hand does. An engine that shows nothing does nothing.
async fn points(
    session: &mut dyn Session,
    x: f64,
    y: f64,
    press: bool,
) -> Result<(), BrowserError> {
    session.input(Input::Point { x, y, press }).await?;
    Ok(())
}

async fn click(session: &mut dyn Session, on: u32, found: &Found) -> Result<(), BrowserError> {
    let at = Input::Click {
        x: found.x,
        y: found.y,
    };
    // A hand would press what covers it. The page's script presses what was meant.
    let pressed = if found.covered {
        points(session, found.x, found.y, true).await?;
        false
    } else {
        session.input(at).await?
    };
    if !pressed {
        run(
            session.evaluates(),
            on,
            "e.focus&&e.focus();e.click();return true",
            &[],
        )
        .await?;
    }
    Ok(())
}

async fn write(
    session: &mut dyn Session,
    on: u32,
    text: &str,
    submit: bool,
) -> Result<String, BrowserError> {
    let found = find(session.evaluates(), on).await?;
    if found.secret {
        return Err(bad(format!(
            "{:?} takes a password, a code or a card, and {THEIRS}.",
            found.label
        )));
    }
    if !matches!(
        &*found.kind,
        "textbox" | "searchbox" | "combobox" | "range" | "color"
    ) {
        return Err(bad(format!(
            "[{on}] is a {} and is not written in.",
            found.kind
        )));
    }
    if text.chars().count() > MAX_TYPED_CHARS {
        return Err(bad(format!(
            "At most {MAX_TYPED_CHARS} characters are written at once."
        )));
    }
    if submit {
        allowed(found.submits.as_deref().unwrap_or_default())?;
    }
    click(session, on, &found).await?;
    // The press may have led to another place to write, as a button that becomes a search does: what
    // has the focus then is where a hand would write. What it says is chosen, and written over.
    let body = "var d=e.ownerDocument,a=d.activeElement;\
        var writes=function(n){return n&&(n.isContentEditable||/^(INPUT|TEXTAREA)$/.test(n.tagName))};\
        if(!writes(a)&&writes(e)){e.focus();a=d.activeElement}\
        if(!writes(a))return 'none';\
        if(secret(a))return 'secret';\
        if(a.tagName==='INPUT'&&/^(date|time|datetime-local|month|week|range|color|number)$/.test(a.type)){J.into=a;return 'value'}\
        if(a.isContentEditable){var r=d.createRange();r.selectNodeContents(a);var s=d.defaultView.getSelection();s.removeAllRanges();s.addRange(r)}\
        else a.select();J.into=a;return 'text'";
    let into = run(session.evaluates(), on, body, &[]).await?;
    let into = into.as_str().unwrap_or("none").to_owned();
    match &*into {
        "secret" => {
            return Err(bad(format!(
                "What it led to takes a password, a code or a card, and {THEIRS}."
            )));
        }
        "none" => return Err(bad(format!("[{on}] does not take what is written."))),
        _ => {}
    }
    let typed = into == "text"
        && if text.is_empty() {
            session.input(Input::Key(Key::Backspace)).await?
        } else {
            session.input(Input::Text(text.to_owned())).await?
        };
    if !typed {
        let body = "var a=J.into;if(!a)return false;\
            if(a.isContentEditable){a.textContent=TEXT}\
            else{var w=a.ownerDocument.defaultView,p=a.tagName==='TEXTAREA'?w.HTMLTextAreaElement:w.HTMLInputElement;\
            Object.getOwnPropertyDescriptor(p.prototype,'value').set.call(a,TEXT)}\
            a.dispatchEvent(new Event('input',{bubbles:true}));a.dispatchEvent(new Event('change',{bubbles:true}));return true";
        run(session.evaluates(), on, body, &[("TEXT", json!(text))]).await?;
    }
    if submit {
        press(session, Key::Enter).await?;
    }
    Ok(found.label)
}

async fn select(session: &mut dyn Session, on: u32, text: &str) -> Result<String, BrowserError> {
    let found = find(session.evaluates(), on).await?;
    if found.kind != "select" {
        return Err(bad(format!("[{on}] has no options: press it.")));
    }
    points(session, found.x, found.y, true).await?;
    let body = "var t=text(TEXT).toLowerCase();\
        var o=Array.prototype.find.call(e.options,function(o){return text(o.text).toLowerCase()===t})||\
        Array.prototype.find.call(e.options,function(o){return o.value.toLowerCase()===t});\
        if(!o||o.disabled)return false;\
        Object.getOwnPropertyDescriptor(e.ownerDocument.defaultView.HTMLSelectElement.prototype,'value').set.call(e,o.value);\
        o.selected=true;e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));return true";
    let chosen = run(session.evaluates(), on, body, &[("TEXT", json!(text))]).await?;
    if chosen == json!(true) {
        Ok(found.label)
    } else {
        Err(bad(format!("[{on}] has no option {text:?} to choose.")))
    }
}

async fn press(session: &mut dyn Session, key: Key) -> Result<(), BrowserError> {
    if matches!(key, Key::Enter | Key::Space) {
        // It presses what has the focus, or the button of the form that has it.
        let body = "var a=document.activeElement;while(a&&a.shadowRoot&&a.shadowRoot.activeElement)a=a.shadowRoot.activeElement;\
            while(a&&a.tagName==='IFRAME'){try{a=a.contentDocument.activeElement}catch(_){return ''}}\
            if(!a||a===document.body)return '';\
            if(/^(textbox|searchbox|combobox)$/.test(kind(a)))return ENTER?(submits(a)||''):'';\
            return label(a)";
        let said = session
            .evaluates()
            .evaluate(&script(body, &[("ENTER", json!(key == Key::Enter))]))
            .await?;
        allowed(said.as_str().unwrap_or_default())?;
    }
    if !session.input(Input::Key(key)).await? {
        let body = "var a=document.activeElement||document.body;var o={key:KEY,bubbles:true,cancelable:true};\
            var went=a.dispatchEvent(new KeyboardEvent('keydown',o));a.dispatchEvent(new KeyboardEvent('keyup',o));\
            if(went&&KEY==='Enter'&&a.form&&a.tagName==='INPUT')a.form.requestSubmit();\
            else if(went&&KEY==='Enter'&&/^(A|BUTTON)$/.test(a.tagName))a.click();return true";
        session
            .evaluates()
            .evaluate(&script(body, &[("KEY", json!(key.name()))]))
            .await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_spends_or_destroys_is_the_persons_to_press() {
        for label in [
            "Pay",
            "Pay now",
            "Pay $12.00",
            "Pay with card",
            "Buy",
            "Buy now",
            "BUY IT NOW",
            "Place order",
            "Place your order",
            "Complete purchase",
            "Confirm payment",
            "Submit order",
            "Donate",
            "Send money",
            "Confirm and pay",
            "Transfer funds",
            "Withdraw",
            "Place bid",
            "Pagar",
            "Comprar agora",
            "Finalizar compra",
            "Confirmar pedido",
            "Transferir",
            "Concluir pagamento",
            "Realizar pago",
        ] {
            assert_eq!(
                refused(label),
                Some("it may spend or move money"),
                "{label}"
            );
        }
        for label in [
            "Delete account",
            "Delete my account",
            "Close your account",
            "Delete this repository",
            "Remove organization",
            "I understand the consequences, delete this repository",
            "Excluir conta",
            "Apagar minha conta",
            "Excluir repositório",
            "Eliminar cuenta",
        ] {
            assert!(
                refused(label).is_some_and(|why| why.contains("come back")),
                "{label}"
            );
        }
        for label in [
            "",
            "Search",
            "Sign in",
            "Add to cart",
            "Checkout",
            "Next",
            "Send",
            "Post",
            "Reply",
            "Delete",
            "Remove from favorites",
            "Payments",
            "Payment settings",
            "Buyers guide",
            "Subscribe",
            "Order history",
            "Delete draft",
            "Close",
            "Close dialog",
            "Accounts",
            "Entrar",
            "Enviar",
            "Compras",
            "Pesquisar",
            "Paypal docs",
            "Repay",
            "Remove filter",
            "Transfers",
        ] {
            assert_eq!(refused(label), None, "{label}");
        }
    }

    #[test]
    fn what_there_is_is_told_in_a_line_each() {
        let found: Listed = serde_json::from_value(json!({
            "items": [
                { "n": 1, "kind": "link", "label": "The \"guide\"", "value": null, "options": null, "state": null },
                { "n": 2, "kind": "textbox", "label": "Email", "value": "a@b.example", "options": null, "state": null },
                { "n": 3, "kind": "select", "label": "Size", "value": "M", "options": ["S", "M"], "state": null },
                { "n": 9, "kind": "checkbox", "label": "", "value": null, "options": null, "state": "checked" }
            ],
            "more": 4, "above": false, "below": true
        }))
        .unwrap();
        assert_eq!(
            told(&found, ""),
            "[1] link \"The \\\"guide\\\"\"\n[2] textbox \"Email\" = \"a@b.example\"\n\
             [3] select \"Size\" = \"M\" of S | M\n[9] checkbox (checked)\n\
             And 4 more: look for one by a word.\nThe page goes on below.\n"
        );
        let none = Listed {
            items: Vec::new(),
            more: 0,
            above: true,
            below: true,
        };
        assert_eq!(
            told(&none, "word"),
            "Nothing here has that in it.\nThe page goes on above and below.\n"
        );
    }

    #[test]
    fn an_act_is_what_it_says_and_nothing_else() {
        let act = |value| serde_json::from_value::<Act>(value);
        assert_eq!(
            act(json!({ "action": "click", "on": 3 })).unwrap(),
            Act::Click { on: 3 }
        );
        assert_eq!(
            act(json!({ "action": "type", "on": 3, "text": "x" })).unwrap(),
            Act::Type {
                on: 3,
                text: "x".into(),
                submit: false
            }
        );
        assert_eq!(
            act(json!({ "action": "press", "key": "enter" })).unwrap(),
            Act::Press { key: Key::Enter }
        );
        for not in [
            json!({ "action": "click" }),
            json!({ "action": "press", "key": "f12" }),
            json!({ "action": "run", "script": "1" }),
            json!({ "on": 3 }),
        ] {
            assert!(act(not).is_err());
        }
    }
}

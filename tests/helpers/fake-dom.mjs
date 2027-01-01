// Minimal DOM stand-in used to run the QwenWork signup page driver offline.
// It supports only what the driver script touches: compound selectors with
// tag / #id / .class / [attr] / [attr="v"] / [attr*="v" i], visibility boxes,
// computed styles, closest(), click() side effects and text collection.

class FakeElement {
  constructor(tag, attrs = {}, opts = {}) {
    this.tagName = String(tag).toUpperCase();
    this.attrs = new Map(Object.entries(attrs));
    this.children = [];
    this.parentElement = null;
    this._text = String(opts.text || "");
    this.rect = { x: 0, y: 0, width: 0, height: 0, ...(opts.rect || {}) };
    this.style = { display: "block", visibility: "visible", opacity: "1", ...(opts.style || {}) };
    this._value = attrs.value != null ? String(attrs.value) : "";
    this.checked = attrs.checked === "true" || attrs.checked === true;
    this.disabled = attrs.disabled === "true" || attrs.disabled === true;
    this.clicks = 0;
    for (const child of opts.children || []) this.append(child);
  }

  append(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  get id() { return this.attrs.get("id") || ""; }
  get className() { return this.attrs.get("class") || ""; }
  get name() { return this.attrs.get("name") || ""; }
  get type() { return this.attrs.get("type") || ""; }
  get placeholder() { return this.attrs.get("placeholder") || ""; }
  get maxLength() {
    const raw = this.attrs.get("maxlength");
    return raw == null ? -1 : Number(raw);
  }
  get value() { return this._value; }
  set value(next) { this._value = String(next ?? ""); }

  getAttribute(name) {
    const key = String(name).toLowerCase();
    return this.attrs.has(key) ? this.attrs.get(key) : null;
  }

  setAttribute(name, value) { this.attrs.set(String(name).toLowerCase(), String(value)); }

  hasAttribute(name) { return this.attrs.has(String(name).toLowerCase()); }

  get textContent() {
    if (!this.children.length) return this._text;
    return this._text + this.children.map((c) => c.textContent).join(" ");
  }

  get innerText() { return this.textContent; }

  getBoundingClientRect() {
    return { x: this.rect.x, y: this.rect.y, width: this.rect.width, height: this.rect.height };
  }

  containsPoint(x, y) {
    const r = this.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height;
  }

  focus() {}
  scrollIntoView() {}
  dispatchEvent() { return true; }

  click() {
    this.clicks += 1;
    // A real click bubbles to the nearest actionable ancestor.
    let ancestor = this.parentElement;
    while (ancestor) {
      const role = ancestor.getAttribute("role");
      if (ancestor.tagName === "BUTTON" || ancestor.tagName === "INPUT"
        || role === "radio" || role === "checkbox" || role === "switch") {
        ancestor.click();
        break;
      }
      ancestor = ancestor.parentElement;
    }
    const role = this.getAttribute("role");
    if (role === "checkbox" || role === "switch") {
      this.setAttribute("aria-checked", "true");
      this.setAttribute("data-state", "checked");
      // A custom widget keeps a hidden native input in sync, like the real one.
      const scope = this.closest("label") || this.parentElement;
      for (const native of scope ? scope.querySelectorAll('input[type="checkbox"]') : []) {
        native.checked = true;
      }
    }
    if (role === "radio") {
      this.setAttribute("aria-checked", "true");
      const group = this.closest('[role="radiogroup"]') || this.parentElement;
      for (const other of group ? group.querySelectorAll('[role="radio"]') : []) {
        if (other !== this) other.setAttribute("aria-checked", "false");
      }
    }
    if (this.tagName === "INPUT" && this.type === "checkbox") this.checked = true;
    if (this.tagName === "INPUT" && this.type === "radio") {
      this.checked = true;
      // A radio group keeps a single checked member.
      let root = this;
      while (root.parentElement) root = root.parentElement;
      const name = this.getAttribute("name");
      for (const other of root.querySelectorAll('input[type="radio"]')) {
        if (other !== this && (!name || other.getAttribute("name") === name)) other.checked = false;
      }
    }
    return true;
  }

  matches(selector) {
    return selector.split(",").some((part) => matchesCompound(this, part.trim()));
  }

  closest(selector) {
    let node = this;
    while (node) {
      if (node.matches(selector)) return node;
      node = node.parentElement;
    }
    return null;
  }

  querySelectorAll(selector) {
    const out = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (child.matches(selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }

  elementFromPoint(x, y) {
    // Layout containers may have no box in this stand-in, so return the deepest
    // element whose own box contains the point.
    let best = null;
    let bestDepth = -1;
    const walk = (node, depth) => {
      for (const child of node.children) {
        if (child.containsPoint(x, y) && depth > bestDepth) {
          best = child;
          bestDepth = depth;
        }
        walk(child, depth + 1);
      }
    };
    walk(this, 0);
    return best;
  }
}

function attrMatches(el, attr, op, rawValue, insensitive) {
  const actual = el.getAttribute(attr);
  if (actual == null) return false;
  if (op === null) return true;
  const expected = rawValue == null ? "" : String(rawValue);
  if (insensitive) {
    const a = actual.toLowerCase();
    const b = expected.toLowerCase();
    return op === "=" ? a === b : a.includes(b);
  }
  return op === "=" ? actual === expected : actual.includes(expected);
}

function matchesCompound(el, selector) {
  let rest = selector.trim();
  if (!rest) return false;
  const tagMatch = rest.match(/^[a-zA-Z][a-zA-Z0-9-]*/);
  if (tagMatch) {
    if (el.tagName !== tagMatch[0].toUpperCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }
  while (rest.length) {
    if (rest[0] === "#") {
      const m = rest.match(/^#([\w-]+)/);
      if (!m || el.id !== m[1]) return false;
      rest = rest.slice(m[0].length);
      continue;
    }
    if (rest[0] === ".") {
      const m = rest.match(/^\.([\w-]+)/);
      if (!m || !el.className.split(/\s+/).includes(m[1])) return false;
      rest = rest.slice(m[0].length);
      continue;
    }
    if (rest[0] === "[") {
      const m = rest.match(/^\[([\w-]+)(?:([*^$~|]?=)\s*"?([^"\]]*)"?\s*(i)?)?\]/);
      if (!m) return false;
      const [, attr, op, value, flag] = m;
      if (!attrMatches(el, attr, op || null, value, flag === "i")) return false;
      rest = rest.slice(m[0].length);
      continue;
    }
    return false;
  }
  return true;
}

export function el(tag, attrs = {}, opts = {}) {
  return new FakeElement(tag, attrs, opts);
}

export function createFakeDom({ body, title = "", url = "https://qwenwork.ai/signin?login_challenge=x" }) {
  const root = el("div", { id: "root" }, { children: [body] });
  const document = {
    title,
    body: root,
    querySelectorAll: (selector) => root.querySelectorAll(selector),
    querySelector: (selector) => root.querySelector(selector),
    elementFromPoint: (x, y) => root.elementFromPoint(x, y),
  };
  const parsed = new URL(url);
  const location = { href: parsed.href, pathname: parsed.pathname, search: parsed.search };
  const HTMLInputElement = class {};
  Object.defineProperty(HTMLInputElement.prototype, "value", {
    configurable: true,
    get() { return this._value; },
    set(next) { this._value = String(next ?? ""); },
  });
  const window = { HTMLInputElement };
  const getComputedStyle = (node) => node.style;
  const Event = class { constructor(type) { this.type = type; } };
  return { document, window, location, getComputedStyle, Event };
}

export function runDriver(dom, expression) {
  const names = Object.keys(dom);
  const values = names.map((name) => dom[name]);
  // eslint-disable-next-line no-new-func
  const fn = new Function(...names, `return (${expression});`);
  return fn(...values);
}

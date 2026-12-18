import type { User } from "./contracts";
import { button, element, errorMessage, field, link, message, showMessage, submit } from "./dom";
import { paths } from "./router";
import type { Screen } from "./screen";

export function showHome(screen: Screen, session: Promise<User | null>, afterSignIn: string): void {
  const hero = element("section", screen.main, undefined, "product-hero");
  element("h1", hero, "Turn novels into playable cinematic worlds");
  element("p", hero, "Upload a book and turn a chapter into an interactive 3D story.");
  element("p", hero, "Explore each scene and make choices that shape how the chapter ends.");
  link(hero, "Play a demo", "#public-demos", "product-button primary-action").onclick = (event) => {
    event.preventDefault();
    const demos = document.getElementById("public-demos");
    demos?.focus();
    demos?.scrollIntoView();
  };

  const demos = element("section", screen.main, undefined, "product-section");
  demos.id = "public-demos";
  demos.tabIndex = -1;
  element("h2", demos, "Play a demo");
  const status = message(demos, "Loading demos…");
  const row = element("div", demos, undefined, "demo-row");
  void loadDemos();

  const account = element("section", screen.main, undefined, "product-section account-section");
  const accountStatus = message(account, "Checking your session…");
  void session.then((user) => {
    if (screen.signal.aborted) return;
    accountStatus.remove();
    if (user) {
      element("h2", account, "Your library");
      link(account, "Open library", paths.library, "product-button");
      return;
    }
    showAuth(account, screen, afterSignIn);
  }).catch((error) => showMessage(accountStatus, errorMessage(error), true));

  async function loadDemos() {
    try {
      const items = await screen.api.demos();
      showMessage(status, items.length ? "" : "No public demos are available yet.");
      for (const demo of items) {
        const card = link(row, demo.title, paths.demo(demo.id), "demo-card");
        element("span", card, "Play demo", "demo-action");
      }
    } catch (error) {
      showMessage(status, errorMessage(error), true);
    }
  }
}

function showAuth(parent: HTMLElement, screen: Screen, afterSignIn: string): void {
  const heading = element("h2", parent, "Sign in");
  const form = element("form", parent, undefined, "product-form");
  const toggle = button(parent, "Create an account", "product-button quiet-action");
  let registering = false;

  function renderForm() {
    heading.textContent = registering ? "Create an account" : "Sign in";
    toggle.textContent = registering ? "I already have an account" : "Create an account";
    form.replaceChildren();
    const email = field(form, "Email", element("input"));
    email.type = "email";
    email.autocomplete = "email";
    email.required = true;
    email.maxLength = 254;
    const password = field(form, "Password", element("input"));
    password.type = "password";
    password.autocomplete = registering ? "new-password" : "current-password";
    password.required = true;
    password.maxLength = 1024;
    if (registering) {
      password.minLength = 8;
      element("p", form, "Use at least 8 characters.", "product-note");
    }
    const status = message(form);
    submit(form, registering ? "Register" : "Sign in", status, async () => {
      const secret = password.value;
      password.value = "";
      toggle.disabled = true;
      try {
        if (registering) await screen.api.register(email.value, secret);
        else await screen.api.login(email.value, secret);
        screen.go(afterSignIn);
      } finally {
        toggle.disabled = false;
      }
    });
  }

  renderForm();
  toggle.onclick = () => {
    registering = !registering;
    renderForm();
    form.querySelector("input")?.focus();
  };
}

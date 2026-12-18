export function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  parent?: HTMLElement,
  text?: string,
  className?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  parent?.append(node);
  return node;
}

export function link(parent: HTMLElement, text: string, href: string, className = "product-link"): HTMLAnchorElement {
  const anchor = element("a", parent, text, className);
  anchor.href = href;
  return anchor;
}

export function button(parent: HTMLElement, text: string, className = "product-button"): HTMLButtonElement {
  const control = element("button", parent, text, className);
  control.type = "button";
  return control;
}

export function field<T extends HTMLElement>(parent: HTMLElement, text: string, control: T): T {
  const label = element("label", parent, text, "product-field");
  label.append(control);
  return control;
}

export function option(select: HTMLSelectElement, value: string, text: string): HTMLOptionElement {
  const item = element("option", select, text);
  item.value = value;
  return item;
}

export function message(parent: HTMLElement, text = ""): HTMLElement {
  const status = element("p", parent, text, "product-message");
  status.setAttribute("role", "status");
  return status;
}

export function showMessage(status: HTMLElement, text: string, error = false): void {
  if (status.textContent !== text) status.textContent = text;
  status.classList.toggle("product-error", error);
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function submit(
  form: HTMLFormElement,
  title: string,
  status: HTMLElement,
  action: () => Promise<void>,
): void {
  const control = button(form, title, "product-button primary-action");
  control.type = "submit";
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (control.disabled) return;
    control.disabled = true;
    showMessage(status, "");
    try {
      await action();
    } catch (error) {
      showMessage(status, errorMessage(error), true);
    } finally {
      control.disabled = false;
    }
  };
}

export function labelFor(value: string): string {
  const words = value.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

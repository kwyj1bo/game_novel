import type { Credential, Provider } from "./contracts";
import { button, element, errorMessage, field, labelFor, message, option, showMessage, submit } from "./dom";
import type { Screen } from "./screen";

export async function showSettings(screen: Screen): Promise<void> {
  element("h1", screen.main, "Settings");
  const section = element("section", screen.main, undefined, "product-section");
  element("h2", section, "Provider credentials");
  element("p", section, "Your key is encrypted on the server, and only its last four characters are ever shown.");
  const listStatus = message(section, "Loading credentials…");
  const rows = element("div", section, undefined, "product-rows");

  const form = element("form", section, undefined, "product-form credential-form");
  form.autocomplete = "off";
  form.inert = true;
  element("h3", form, "Add a credential");
  const provider = field(form, "Provider", element("select"));
  option(provider, "anthropic", "Anthropic");
  option(provider, "openai", "OpenAI");
  option(provider, "fake", "Fake (offline testing)");
  const key = field(form, "API key", element("input"));
  key.type = "password";
  key.autocomplete = "off";
  key.required = true;
  key.maxLength = 512;
  const models = field(form, "Models by task (optional)", element("textarea"));
  models.rows = 3;
  const modelHint = element("p", form, "Use one task=model entry per line. Use default=model to set the default.", "product-note");
  modelHint.id = "credential-models-hint";
  models.setAttribute("aria-describedby", modelHint.id);
  const budget = field(form, "Maximum USD per job", element("input"));
  budget.type = "number";
  budget.step = "any";
  budget.max = "1000";
  budget.value = "2";
  budget.required = true;
  const feedback = message(form);
  submit(form, "Save credential", feedback, async () => {
    const secret = key.value;
    key.value = "";
    try {
      const maxUsd = budget.valueAsNumber;
      if (!(maxUsd > 0)) throw new Error("Enter a maximum USD amount greater than zero.");
      const parsed = parseModels(models.value, secret);
      const credential = await screen.api.addCredential({
        provider: provider.value as Provider,
        api_key: secret,
        models: parsed,
        max_usd: maxUsd,
      });
      if (screen.signal.aborted) return;
      showCredential(screen, rows, credential, onDelete);
      form.reset();
      showMessage(listStatus, "");
      showMessage(feedback, "Credential saved.");
    } catch (error) {
      const detail = errorMessage(error);
      throw new Error(secret ? detail.replaceAll(secret, "[redacted]") : detail);
    }
  });

  function onDelete() {
    if (!rows.firstChild) showMessage(listStatus, "No saved credentials.");
  }

  try {
    const items = await screen.api.credentials();
    if (screen.signal.aborted) return;
    for (const credential of items) showCredential(screen, rows, credential, onDelete);
    showMessage(listStatus, rows.firstChild ? "" : "No saved credentials.");
  } catch (error) {
    showMessage(listStatus, errorMessage(error), true);
  } finally {
    form.inert = false;
  }
}

function showCredential(screen: Screen, parent: HTMLElement, credential: Credential, onDelete: () => void): void {
  const row = element("article", parent, undefined, "product-row");
  const detail = element("div", row);
  element("h3", detail, `${labelFor(credential.provider)} ${credential.masked_key}`);
  const validation = message(detail, credential.validated ? "Validated" : "Pending validation");
  element("p", detail, `Maximum $${credential.max_usd} per job`, "product-note");
  for (const [task, model] of Object.entries(credential.models)) {
    element("p", detail, `${labelFor(task)} · ${model}`, "product-note");
  }
  const actions = element("div", row, undefined, "product-actions");
  const validate = button(actions, "Validate");
  const remove = button(actions, "Delete");
  remove.setAttribute("aria-label", `Delete ${credential.provider} credential`);
  validate.onclick = () => void update(async () => {
    const result = await screen.api.validateCredential(credential.id);
    showMessage(validation, result.valid ? "Validated" : "The provider rejected this credential.", !result.valid);
  });
  remove.onclick = () => {
    if (!window.confirm(`Delete the ${credential.provider} credential?`)) return;
    void update(async () => {
      await screen.api.deleteCredential(credential.id);
      row.remove();
      onDelete();
    });
  };

  async function update(action: () => Promise<void>) {
    validate.disabled = remove.disabled = true;
    try {
      await action();
    } catch (error) {
      showMessage(validation, errorMessage(error), true);
    } finally {
      validate.disabled = remove.disabled = false;
    }
  }
}

function parseModels(text: string, key: string): Record<string, string> {
  const entries = new Map<string, string>();
  for (const line of text.split("\n").map((line) => line.trim()).filter(Boolean)) {
    const [task, model, ...rest] = line.split("=").map((part) => part.trim());
    if (!task || !model || rest.length) throw new Error("Enter models as task=model, one per line.");
    if (key && (task.includes(key) || model.includes(key))) throw new Error("Remove the key from the model settings.");
    if (entries.has(task)) throw new Error("Enter each task once.");
    entries.set(task, model);
  }
  return Object.fromEntries(entries);
}

// Fit check (homepage panel, charger plug-size guide, collection help card pop-up): the goal sets the field wording;
// one pre-typed message goes to the AI chat or a manager.
// Listeners are delegated on document so forms re-rendered by the theme editor keep working.
const fitStrings = (form) => {
  form.fitStrings ??= JSON.parse(form.querySelector('[data-fit-strings]').textContent);
  return form.fitStrings;
};
const fitGoal = (form) => form.querySelector('input[name="goal"]:checked').value;

// The pre-typed message is always Ukrainian, whatever the page language: visitors on /en/ often don't read English.
// The intro names where it came from (data-fit), which keeps these apart from the product-page fit check.
const FIT_INTRO = {
  home: 'Вітаю! (з головної)',
  charger: 'Вітаю! (з каталогу перехідників для зарядки ноутбука)',
  memory: "Вітаю! (з каталогу оперативної пам'яті)",
  ssd: 'Вітаю! (з каталогу SSD дисків)',
};
const FIT_GOAL = {
  memory: ["пам'ять", 'Модель ноутбука або ПК'],
  charger: ['кабель для зарядки ноутбука', 'Модель ноутбука'],
  adapter: ['перехідник', "Що з чим з'єднати"],
  ssd: ['SSD диск', 'Модель ноутбука або ПК'],
};
const fitDraft = (form) => {
  const goal = fitGoal(form);
  const [name, label] = FIT_GOAL[goal];
  const lines = [FIT_INTRO[form.dataset.fit], `Шукаю: ${name}`, `${label}: ${form.elements.model.value.trim()}`];
  const installed = form.elements.installed.value.trim();
  if (goal === 'memory' && installed) lines.push(`Стоїть зараз: ${installed}`);
  return lines.join('\n');
};

// Messenger links end with an empty text/draft parameter; keep them filled so open-in-new-tab carries the message too.
// encodeURIComponent writes spaces as %20; a "+" may show literally in messengers (same as the product page).
const updateFitLinks = (form) => {
  const draft = encodeURIComponent(fitDraft(form));
  form.querySelectorAll('a[data-channel="telegram"], a[data-channel="viber"]').forEach((link) => {
    link.dataset.base ??= link.getAttribute('href');
    link.href = link.dataset.base + draft;
  });
};

const setFitGoal = (form, goal) => {
  const { label, placeholder } = fitStrings(form)[goal];
  form.querySelector(`input[name="goal"][value="${goal}"]`).checked = true;
  form.querySelector('[data-fit-label]').textContent = label;
  form.elements.model.placeholder = placeholder;
  form.querySelector('[data-fit-installed]').hidden = goal !== 'memory';
  updateFitLinks(form);
};

const showFitError = (form, show) => {
  if (show) form.elements.model.setAttribute('aria-invalid', 'true');
  else form.elements.model.removeAttribute('aria-invalid');
  form.querySelector('.home-fit__error').hidden = !show;
};

const hasShopAIChat = () => typeof window.ShopAIChat?.open === 'function';
const syncFitAI = () => {
  document.querySelectorAll('[data-fit]').forEach((form) => form.classList.toggle('home-fit__form--noai', !hasShopAIChat()));
};

// Returns false when the model is missing, so the caller can stop the link
const sendFit = (form, channel) => {
  if (channel !== 'phone') {
    if (!form.elements.model.value.trim()) {
      showFitError(form, true);
      form.elements.model.focus();
      return false;
    }
    showFitError(form, false);
  }

  // The collection help card's pop-up (top layer) would cover the chat
  form.closest('dialog')?.close();
  if (channel === 'ai') window.ShopAIChat.open(fitDraft(form));
  return true;
};

document.addEventListener('change', (event) => {
  const form = event.target.closest('[data-fit]');
  if (form && event.target.name === 'goal') setFitGoal(form, event.target.value);
});

document.addEventListener('input', (event) => {
  const form = event.target.closest('[data-fit]');
  if (!form) return;
  if (event.target.name === 'model' && event.target.value.trim()) showFitError(form, false);
  updateFitLinks(form);
});

document.addEventListener('click', (event) => {
  // Links like the RAM picker's "check by model" preset the goal before jumping to #fit
  const preset = event.target.closest('a[data-goal]');
  const fit = preset && document.getElementById('fit');
  if (fit?.matches('[data-fit]')) setFitGoal(fit, preset.dataset.goal);

  const link = event.target.closest('[data-fit] a[data-channel]');
  if (link && !sendFit(link.closest('[data-fit]'), link.dataset.channel)) event.preventDefault();

  // Collection help card (snippets/help-card.liquid): its button opens the model helper pop-up; the close button
  // and a click on the backdrop (the dialog itself, outside the form) close it
  const opener = event.target.closest('[data-fit-open]');
  const dialog = opener && document.getElementById(opener.dataset.fitOpen);
  if (dialog) {
    event.preventDefault();
    dialog.showModal();
    dialog.querySelector('input[name="model"]').focus();
  }
  if (event.target.closest('[data-fit-close]') || event.target.matches('dialog.help-dialog')) {
    event.target.closest('dialog').close();
  }
});

document.addEventListener('submit', (event) => {
  const form = event.target.closest('[data-fit]');
  if (!form) return;
  event.preventDefault();
  // Without the chat, Enter goes to the main button: Telegram
  if (hasShopAIChat()) sendFit(form, 'ai');
  else form.querySelector('a[data-channel="telegram"]').click();
});

syncFitAI();
document.addEventListener('shop-ai-chat:ready', syncFitAI);
document.addEventListener('shopify:section:load', syncFitAI);

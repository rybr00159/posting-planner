import { h, replace } from './dom.js';
import { S, connect, load, hashRepo, commit } from './data.js';
import { settings } from './store.js';

export function mountConnect() {
  const saved = settings.load();
  const repoIn = h('input', { type: 'text', id: 'c-repo', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', placeholder: 'owner/name',
    value: hashRepo() || (saved.owner && saved.repo ? `${saved.owner}/${saved.repo}` : '') });
  const tokIn = h('input', { type: 'password', id: 'c-token', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', 'aria-label': 'Access token' });
  const show = h('button', { type: 'button', class: 'btn', 'aria-pressed': 'false', onclick: () => {
    const on = tokIn.type === 'password'; tokIn.type = on ? 'text' : 'password';
    show.textContent = on ? 'Hide' : 'Show'; show.setAttribute('aria-pressed', String(on));
  } }, 'Show');
  const err = h('p', { class: 'err', role: 'alert' });
  const go = h('button', { type: 'submit', class: 'btn primary' }, 'Connect');
  const form = h('form', { onsubmit: async (e) => {
    e.preventDefault();
    go.disabled = true; go.textContent = 'Connecting...';
    const ok = await connect(repoIn.value, tokIn.value);
    go.disabled = false; go.textContent = 'Connect';
    if (ok) { tokIn.value = ''; tokIn.type = 'password'; show.textContent = 'Show'; await load(); } else commit();
  } },
  h('label', { class: 'field', for: 'c-repo' }, 'Repository', repoIn),
  h('div', { class: 'field' }, h('label', { for: 'c-token' }, 'Access token'), h('div', { class: 'pwrow' }, tokIn, show)),
  err, go);
  const el = h('section', { class: 'connect' },
    h('h1', null, 'Posting planner'),
    h('p', null, 'Choose which videos go to TikTok and Instagram, when, and with which caption. Your plan is saved to your private repository, and the posting job takes it from there.'),
    h('p', { class: 'muted' }, 'Paste the repository name and an access token once. They stay in this browser.'),
    form,
    h('details', { class: 'more' }, h('summary', null, 'How do I get a token?'),
      h('ol', { class: 'steps' },
        h('li', null, 'On GitHub open Settings, then Developer settings, then Fine-grained tokens, then Generate new token.'),
        h('li', null, 'Under Repository access choose "Only select repositories" and pick this repository.'),
        h('li', null, 'Under Permissions set Contents to "Read and write". Optionally set Actions to "Read and write" for the Run job now button.'),
        h('li', null, 'Generate the token and copy it.'),
        h('li', null, 'Paste it above. It is stored only in this browser.'))));
  return { el, update() {
    el.classList.toggle('hidden', S.phase !== 'connect');
    err.textContent = S.connectError || '';
    if (S.prefill && !repoIn.value) repoIn.value = S.prefill;
  } };
}

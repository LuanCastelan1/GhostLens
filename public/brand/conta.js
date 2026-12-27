'use strict';

const auth = window.supabase?.createClient('https://mbelyevitfksmknlyhgr.supabase.co', 'sb_publishable_MePEjLaShnmXt8xwafSxew_iXNXhfi1').auth;
const url = new URL(location.href);
const destinations = new Map([['admin', '/admin'], ['editor', '/editor']]);
const creator = url.searchParams.get('criador') || '';
const template = url.searchParams.get('template') || '';
const creatorDestination = /^[a-f0-9]{12}$/.test(creator) ? new URLSearchParams({ criador: creator }) : null;
if (creatorDestination && /^[a-f0-9-]{36}$/.test(template)) creatorDestination.set('template', template);
if (creatorDestination && url.searchParams.get('tipo') === 'video') creatorDestination.set('tipo', 'video');
const plan = url.searchParams.get('plano');
const planDestination = ['solo', 'pro', 'agency'].includes(plan) ? '/studio?plano=' + plan : null;
const destination = destinations.get(url.searchParams.get('destino')) ||
  planDestination || (creatorDestination ? '/studio?' + creatorDestination : '/studio');
const forms = {
  login: ['Entre na sua conta.', 'Acesse suas personas, seus projetos e o Ghost Studio.', 'Entrar'],
  register: ['Crie sua conta.', 'Seu ponto de partida para criar com o GhostLens.', 'Criar conta'],
  reset: ['Recupere sua senha.', 'Informe o e-mail associado à sua conta.', 'Enviar link']
};
const form = document.getElementById('account-form');
const email = document.getElementById('account-email');
const fullName = document.getElementById('account-name');
const password = document.getElementById('account-password');
const confirmPassword = document.getElementById('account-confirm');
const feedback = document.getElementById('account-status');
const submit = document.getElementById('account-submit');
const modeButtons = [...document.querySelectorAll('[data-mode]')];
const reset = document.getElementById('account-reset');
let mode;
let busy = false;

function selectMode(next) {
  mode = next;
  const [title, intro, button] = forms[mode];
  document.getElementById('account-title').textContent = title;
  document.getElementById('account-intro').textContent = intro;
  document.getElementById('account-password-fields').hidden = mode === 'reset';
  document.getElementById('account-confirm-row').hidden = mode !== 'register';
  document.getElementById('account-name-row').hidden = mode !== 'register';
  fullName.required = mode === 'register';
  modeButtons.forEach(item => item.setAttribute('aria-pressed', String(item.dataset.mode === mode)));
  submit.textContent = button;
  password.required = mode !== 'reset';
  password.minLength = mode === 'register' ? 8 : 0;
  password.autocomplete = mode === 'register' ? 'new-password' : 'current-password';
  confirmPassword.required = mode === 'register';
  reset.hidden = mode !== 'login';
  feedback.textContent = '';
}

modeButtons.forEach(item => item.addEventListener('click', () => selectMode(item.dataset.mode)));
reset.addEventListener('click', () => selectMode('reset'));
selectMode(url.searchParams.get('modo') === 'cadastro' ? 'register' : 'login');

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (busy) return;
  if (!auth) {
    feedback.textContent = 'Serviço de conta indisponível. Recarregue a página e tente novamente.';
    return;
  }
  const action = mode;
  const name = fullName.value.trim();
  if (action === 'register' && (name.length < 2 || name.length > 100)) {
    feedback.textContent = 'Informe seu nome, de 2 a 100 caracteres.';
    fullName.focus();
    return;
  }
  if (action === 'register' && password.value !== confirmPassword.value) {
    feedback.textContent = 'As senhas precisam ser iguais.';
    confirmPassword.focus();
    return;
  }
  busy = true;
  [submit, reset, ...modeButtons].forEach(button => { button.disabled = true; });
  feedback.textContent = 'Aguarde…';
  try {
    const credentials = { email: email.value.trim(), password: password.value };
    if (action === 'reset') {
      const { error } = await auth.resetPasswordForEmail(credentials.email, { redirectTo: location.origin + '/studio' });
      if (error) throw error;
      feedback.textContent = 'Se houver uma conta para esse e-mail, você receberá um link de recuperação.';
      return;
    }
    const { data, error } = action === 'register'
      ? await auth.signUp({
          ...credentials,
          options: {
            emailRedirectTo: location.origin + (planDestination || '/studio'),
            data: { full_name: name, signup_origin: 'ghostlens' }
          }
        })
      : await auth.signInWithPassword(credentials);
    if (error) {
      if (error.code === 'email_not_confirmed') {
        feedback.textContent = 'Confirme seu e-mail antes de entrar.';
        return;
      }
      throw error;
    }
    if (data.session) {
      location.assign(destination);
      return;
    }
    selectMode('login');
    feedback.textContent = 'Confira sua caixa de entrada para confirmar o cadastro.';
  } catch {
    feedback.textContent = action === 'login' ? 'Não foi possível entrar. Confira o e-mail e a senha.'
      : 'Não foi possível concluir agora. Tente novamente.';
  } finally {
    password.value = '';
    confirmPassword.value = '';
    [submit, reset, ...modeButtons].forEach(button => { button.disabled = false; });
    busy = false;
  }
});

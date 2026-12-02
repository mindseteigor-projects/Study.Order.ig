// ============================================================
// STUDY ORDER — APP.JS (BLINDADO)
// A segurança real fica no banco (RLS, triggers e RPCs admin_*).
// O front-end só valida por conveniência: nunca confie nele.
// ============================================================
'use strict';

(() => {
  // ---------- Cliente Supabase ----------
  const jwtRole = (key) => {
    try {
      const p = String(key).split('.');
      if (p.length !== 3) return null;
      return JSON.parse(atob(p[1].replace(/-/g, '+').replace(/_/g, '/'))).role || null;
    } catch { return null; }
  };
  let sb = null;
  let bootError = '';
  let STORAGE_PREFIX = '';
  try {
    const url = String(window.SUPABASE_URL || '');
    const key = String(window.SUPABASE_ANON_KEY || '');
    if (!url.startsWith('https://')) throw new Error('SUPABASE_URL inválida (use https).');
    if (jwtRole(key) === 'service_role') {
      bootError = 'Chave service_role detectada no config.js. Remova-a e rotacione as chaves imediatamente.';
      throw new Error(bootError);
    }
    STORAGE_PREFIX = `${url.replace(/\/$/, '')}/storage/v1/object/public/imagens/`;
    sb = window.supabase.createClient(url, key, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
    });
  } catch (err) {
    console.error('Erro ao inicializar Supabase Client:', err);
    sb = null;
  }

  // ---------- Estado ----------
  const state = {
    user: null, profile: null, authMode: 'login', initialized: false,
    subjects: [], subjectId: null, groups: [], myGroups: new Set(), groupId: null,
    dmUserId: null, following: new Set(), postFileUrl: null, groupFile: null,
    feedPage: 0, myPosts: []
  };
  const PAGE_SIZE = 15;
  const MAX_FILE = 20 * 1024 * 1024;
  const MAX_AVATAR = 5 * 1024 * 1024;
  const MAX_NOTES = 50000;
  const ALLOW_EXTERNAL_IMAGES = false; // true = renderiza imagens de qualquer https (permite rastreamento de IP)
  const IMG_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif'];
  const AVATAR_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
  const VID_TYPES = ['video/mp4', 'video/webm'];
  const DOC_TYPES = ['application/pdf', 'text/plain', 'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document'];
  const EXT = {
    'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'image/avif': 'avif',
    'video/mp4': 'mp4', 'video/webm': 'webm', 'application/pdf': 'pdf', 'text/plain': 'txt',
    'application/msword': 'doc',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx'
  };
  const UPLOAD_FOLDERS = ['avatars', 'posts', 'groups', 'subjects'];
  const TITLES = {
    feedView: '💬 Feed & Posts', dashboard: '📚 Meus Estudos', allTasksView: '📅 Provas & Tarefas',
    groupsView: '👥 Grupos & Comunidades', messagesView: '💬 Mensagens (DMs)',
    notificationsView: '🔔 Notificações', profileView: '👤 Meu Perfil', proView: '⭐ Plano PRO',
    adminView: '🛡️ Painel Admin'
  };
  const NOTIF_TEXT = {
    like: 'curtiu a tua publicação.', comment: 'comentou na tua publicação.',
    follow: 'começou a seguir-te.', contact_request: 'enviou-te um convite de contacto.'
  };
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const USERNAME_RE = /^[a-z0-9._]{3,30}$/;
  const POST_SELECT = 'id,user_id,content,media_url,media_type,created_at,post_comments(count)';
  const postCache = new Map();
  const profileCache = new Map();
  let feedToken = 0;
  let toastTimer = null;
  let searchTimer = null;

  class UserError extends Error {}

  // ---------- Utilitários ----------
  const $ = (id) => document.getElementById(id);
  const me = () => state.user.id;
  const isVisible = (id) => { const el = $(id); return !!el && !el.classList.contains('hidden'); };
  const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (m) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' })[m]);
  const safeUrl = (u) => {
    try {
      const x = new URL(String(u || '').trim(), location.href);
      return (x.protocol === 'http:' || x.protocol === 'https:') ? x.href : '';
    } catch { return ''; }
  };
  // mídia: somente https e, por padrão, somente do próprio Storage
  const mediaUrl = (u) => {
    const x = safeUrl(u);
    if (!x || !x.startsWith('https://')) return '';
    return (ALLOW_EXTERNAL_IMAGES || x.startsWith(STORAGE_PREFIX)) ? x : '';
  };
  const localDate = (d = new Date()) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const isValidDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + 'T00:00:00'));
  const fmtDate = (iso) => new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' });
  const fmtDateTime = (iso) => new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

  function toast(msg) {
    const t = $('toast'); if (!t) return;
    t.textContent = msg; t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 3500);
  }
  // mensagens de erro genéricas: nunca exibe detalhes internos do banco
  function errMsg(error) {
    const code = error?.code || '';
    const msg = String(error?.message || '');
    if (code === '54000' || /Muitas requisi/i.test(msg)) return 'Muitas ações em pouco tempo. Aguarde um instante.';
    if (code === '42501' || /row-level security|permission denied|forbidden/i.test(msg)) return 'Sem permissão para esta ação.';
    if (code === '23505') return 'Registro duplicado.';
    if (code === '23514') return 'Dados inválidos (tamanho ou formato).';
    if (code === '23503') return 'Item relacionado não encontrado.';
    return 'Não foi possível concluir a ação.';
  }
  function fail(prefix, error) { console.warn(prefix, error); toast(`${prefix} ${errMsg(error)}`); }
  const lastRun = {};
  function tooFast(key, ms = 800) {
    const n = Date.now();
    if (lastRun[key] && n - lastRun[key] < ms) return true;
    lastRun[key] = n; return false;
  }
  function openModal(html) { $('modalBody').innerHTML = html; $('modal').classList.remove('hidden'); }
  function closeModal() { $('modal').classList.add('hidden'); $('modalBody').innerHTML = ''; }
  function linkify(text) {
    if (!text) return '';
    return esc(text).replace(/https?:\/\/[^\s<]+/gi, (raw) => {
      const trailing = (raw.match(/[.,;:!?)]+$/) || [''])[0];
      const shown = trailing ? raw.slice(0, -trailing.length) : raw;
      const href = safeUrl(shown.replace(/&amp;/g, '&'));
      if (!href) return raw;
      const internal = href.startsWith(location.origin) && href.includes('#post-');
      return `<a class="link" href="${esc(href)}"${internal ? '' : ' target="_blank" rel="noopener noreferrer"'}>${shown}</a>${trailing}`;
    });
  }

  // ---------- Perfis públicos (view public_profiles: sem lat/lng, idade, cargo) ----------
  const nameOf = (id) => profileCache.get(id)?.username || 'utilizador';
  async function hydrate(ids) {
    const need = [...new Set((ids || []).filter((i) => UUID_RE.test(i || '') && !profileCache.has(i)))];
    for (let i = 0; i < need.length; i += 100) {
      const chunk = need.slice(i, i + 100);
      const { data } = await sb.from('public_profiles').select('id,username,avatar_url,bio,is_pro').in('id', chunk);
      (data || []).forEach((p) => profileCache.set(p.id, p));
      chunk.forEach((id) => { if (!profileCache.has(id)) profileCache.set(id, { id, username: 'utilizador' }); });
    }
  }
  async function usernameOf(id) { await hydrate([id]); return nameOf(id); }

  // ---------- Canais realtime (sempre limpos antes de recriar) ----------
  const chans = {};
  function dropChan(key) { if (chans[key]) { sb.removeChannel(chans[key]); delete chans[key]; } }
  function setChan(key, channel) { dropChan(key); chans[key] = channel; }
  function dropAllChans() { Object.keys(chans).forEach(dropChan); }

  // ---------- Upload (valida tipo declarado + assinatura real do arquivo) ----------
  async function sniffMime(file) {
    const b = new Uint8Array(await file.slice(0, 16).arrayBuffer());
    const at = (o, s) => [...s].every((c, i) => b[o + i] === c.charCodeAt(0));
    const is = (...a) => a.every((v, i) => b[i] === v);
    if (is(0xFF, 0xD8, 0xFF)) return 'image/jpeg';
    if (is(0x89, 0x50, 0x4E, 0x47)) return 'image/png';
    if (at(0, 'GIF8')) return 'image/gif';
    if (at(0, 'RIFF') && at(8, 'WEBP')) return 'image/webp';
    if (at(4, 'ftyp')) return (at(8, 'avif') || at(8, 'avis')) ? 'image/avif' : 'video/mp4';
    if (is(0x1A, 0x45, 0xDF, 0xA3)) return 'video/webm';
    if (at(0, '%PDF')) return 'application/pdf';
    if (is(0x50, 0x4B, 0x03, 0x04)) return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    if (is(0xD0, 0xCF, 0x11, 0xE0)) return 'application/msword';
    return null;
  }
  async function validateFile(file, allowed, maxSize = MAX_FILE) {
    if (!file || !allowed.includes(file.type)) throw new UserError('Tipo de ficheiro não permitido.');
    if (file.size <= 0) throw new UserError('Ficheiro vazio.');
    if (file.size > maxSize) throw new UserError(`Ficheiro acima de ${Math.round(maxSize / 1048576)} MB.`);
    if (file.type === 'text/plain') {
      const head = new Uint8Array(await file.slice(0, 1024).arrayBuffer());
      if (head.includes(0)) throw new UserError('O ficheiro de texto é inválido.');
    } else if ((await sniffMime(file)) !== file.type) {
      throw new UserError('O conteúdo do ficheiro não corresponde ao tipo informado.');
    }
  }
  const uploadErr = (err) => (err instanceof UserError ? err.message : errMsg(err));
  async function uploadFile(file, folder, allowed, maxSize = MAX_FILE) {
    if (!UPLOAD_FOLDERS.includes(folder)) throw new UserError('Pasta inválida.');
    await validateFile(file, allowed, maxSize);
    const path = `${me()}/${folder}/${crypto.randomUUID()}.${EXT[file.type]}`;
    const { error } = await sb.storage.from('imagens').upload(path, file, {
      contentType: file.type, upsert: false, cacheControl: '3600'
    });
    if (error) throw error;
    return sb.storage.from('imagens').getPublicUrl(path).data.publicUrl;
  }

  // ============================================================
  // AUTENTICAÇÃO
  // ============================================================
  const authFails = [];
  function authLocked() {
    const now = Date.now();
    while (authFails.length && now - authFails[0] > 60000) authFails.shift();
    return authFails.length >= 5;
  }
  function setupAuth() {
    document.querySelectorAll('.auth-tab').forEach((tab) => tab.addEventListener('click', () => {
      document.querySelectorAll('.auth-tab').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      state.authMode = tab.dataset.auth;
      const signup = state.authMode === 'signup';
      $('usernameFieldContainer').classList.toggle('hidden', !signup);
      $('usernameInput').required = signup;
      $('authSubmit').textContent = signup ? 'Criar conta' : 'Entrar';
      $('password').autocomplete = signup ? 'new-password' : 'current-password';
      $('authMsg').textContent = '';
    }));
    $('authForm').addEventListener('submit', (e) => { e.preventDefault(); submitAuth(); });
  }
  async function submitAuth() {
    const msg = $('authMsg'), btn = $('authSubmit');
    const email = $('email').value.trim();
    const password = $('password').value;
    const username = $('usernameInput').value.trim().replace(/^@/, '').toLowerCase();
    msg.className = 'form-msg';
    if (!email || !password) { msg.textContent = 'Preencha o e-mail e a senha.'; return; }
    if (!sb) { msg.textContent = bootError || 'Erro de inicialização do cliente Supabase.'; return; }
    if (authLocked()) { msg.textContent = 'Muitas tentativas. Aguarde 1 minuto e tente de novo.'; return; }
    const signup = state.authMode === 'signup';
    if (signup && !USERNAME_RE.test(username)) {
      msg.textContent = 'Utilizador: 3 a 30 caracteres (letras, números, ponto ou _).'; return;
    }
    if (signup && password.length < 10) { msg.textContent = 'Use uma senha com pelo menos 10 caracteres.'; return; }
    btn.disabled = true; msg.textContent = 'A processar...';
    try {
      if (signup) {
        const { data, error } = await sb.auth.signUp({
          email, password,
          options: { data: { username }, emailRedirectTo: location.origin + location.pathname }
        });
        if (error) throw error;
        if (data.session) { await enterApp(data.session.user); }
        else { msg.className = 'form-msg ok'; msg.textContent = 'Se os dados estiverem corretos, enviamos um e-mail de confirmação. Confirme e faça login.'; }
      } else {
        const { data, error } = await sb.auth.signInWithPassword({ email, password });
        if (error) throw error;
        await enterApp(data.user);
      }
    } catch (err) {
      authFails.push(Date.now());
      console.warn('Falha na autenticação:', err?.code || err?.status);
      if (err?.status === 429 || err?.code === 'over_request_rate_limit') msg.textContent = 'Muitas tentativas. Aguarde um pouco.';
      else if (err?.code === 'weak_password') msg.textContent = 'Senha fraca ou já vazada. Escolha outra com 10+ caracteres.';
      else msg.textContent = signup
        ? 'Não foi possível criar a conta. Verifique os dados e tente novamente.'
        : 'E-mail ou senha incorretos (ou e-mail ainda não confirmado).';
    } finally { btn.disabled = false; }
  }
  async function checkUser() {
    try {
      const { data: { session }, error } = await sb.auth.getSession();
      if (error) throw error;
      if (session?.user) await enterApp(session.user); else showAuth();
    } catch (err) {
      console.warn('Erro ao verificar sessão:', err);
      showAuth();
    }
  }
  async function enterApp(user) {
    state.user = user;
    await loadProfile();
    if (state.profile?.is_banned) {
      await sb.auth.signOut();
      state.user = null; state.profile = null;
      showAuth(); $('authMsg').textContent = 'Esta conta está suspensa.';
      return;
    }
    $('authScreen').classList.add('hidden');
    $('app').classList.remove('hidden');
    $('userEmail').textContent = user.email || '';
    initApp();
  }
  function showAuth() { $('authScreen').classList.remove('hidden'); $('app').classList.add('hidden'); }
  async function loadProfile() {
    const fallback = { id: me(), username: (state.user.email || 'utilizador').split('@')[0], role: 'user', is_pro: false };
    try {
      const { data } = await sb.from('profiles').select('*').eq('id', me()).maybeSingle();
      state.profile = data || fallback;
    } catch (err) {
      console.warn('Erro ao carregar perfil:', err);
      state.profile = fallback;
    }
    profileCache.set(me(), { id: me(), username: state.profile.username, avatar_url: state.profile.avatar_url, bio: state.profile.bio, is_pro: state.profile.is_pro });
    // só conveniência visual: o servidor valida o admin em toda RPC/policy
    $('adminNavBtn').classList.toggle('hidden', state.profile.role !== 'admin');
  }
  async function logout() {
    dropAllChans();
    state.user = null;
    await sb.auth.signOut();
    location.reload();
  }

  // ============================================================
  // NAVEGAÇÃO
  // ============================================================
  function setActiveNav(target) {
    document.querySelectorAll('.nav-link').forEach((b) => b.classList.toggle('active', b.dataset.target === target));
  }
  function showView(id) {
    document.querySelectorAll('.view').forEach((v) => v.classList.add('hidden'));
    $(id)?.classList.remove('hidden');
    $('sidebar').classList.remove('open');
  }
  function navigate(target) {
    dropChan('group'); dropChan('dm'); dropChan('subject');
    state.groupId = null; state.dmUserId = null; state.subjectId = null;
    setActiveNav(target); showView(target);
    $('breadcrumb').textContent = TITLES[target] || '';
    const loaders = {
      feedView: () => loadPosts(true), dashboard: loadDashboard, allTasksView: loadAllTasksView,
      groupsView: loadGroups, messagesView: openMessagesView, notificationsView: loadNotifications,
      profileView: loadProfileView, adminView: renderAdmin
    };
    loaders[target]?.();
  }
  function setupNavigation() {
    document.querySelectorAll('.nav-link').forEach((btn) =>
      btn.addEventListener('click', () => navigate(btn.dataset.target)));
    $('logoutBtn').addEventListener('click', logout);
    $('mobileBtn').addEventListener('click', () => $('sidebar').classList.toggle('open'));
    $('closeModal').addEventListener('click', closeModal);
    $('modal').addEventListener('click', (e) => { if (e.target === $('modal')) closeModal(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });
    window.addEventListener('hashchange', gotoPostFromHash);
  }
  function setupTheme() {
    try { if (localStorage.getItem('so-theme') === 'light') document.body.classList.add('light'); } catch { /* ignore */ }
    $('themeBtn').addEventListener('click', () => {
      const light = document.body.classList.toggle('light');
      try { localStorage.setItem('so-theme', light ? 'light' : 'dark'); } catch { /* ignore */ }
    });
  }
  async function gotoPostFromHash() {
    const m = location.hash.match(/^#post-(.+)$/);
    if (!m || !UUID_RE.test(m[1]) || !state.user) return;
    const id = m[1];
    dropChan('group'); dropChan('dm'); dropChan('subject');
    setActiveNav('feedView'); showView('feedView'); $('breadcrumb').textContent = TITLES.feedView;
    await loadPosts(true);
    if (!$('post-' + id)) {
      const { data } = await sb.from('posts').select(POST_SELECT).eq('id', id).maybeSingle();
      if (data) { await hydrate([data.user_id]); $('postsList').prepend(buildPostCard(data)); }
    }
    const card = $('post-' + id);
    if (card) {
      card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      card.classList.add('highlight');
      setTimeout(() => card.classList.remove('highlight'), 3000);
    } else toast('Publicação não encontrada.');
  }

  // ============================================================
  // BANNER GLOBAL
  // ============================================================
  async function loadGlobalBanner() {
    const box = $('systemGlobalBanner');
    const { data: b } = await sb.from('global_announcements').select('message,type')
      .eq('is_active', true).order('created_at', { ascending: false }).limit(1).maybeSingle();
    if (!b?.message) { box.innerHTML = ''; return; }
    const type = ['warning', 'success'].includes(b.type) ? b.type : 'info';
    const badge = { warning: '⚠️ AVISO IMPORTANTE', success: '🎉 NOVIDADE', info: '📢 COMUNICADO OFICIAL' }[type];
    box.innerHTML = `<div class="banner banner-${type}">
      <div class="banner-top"><span class="banner-badge">${badge}</span>
      <button class="banner-close" data-act="close-banner" aria-label="Fechar aviso">✕</button></div>
      <div class="banner-msg">${linkify(b.message)}</div></div>`;
  }

  // ============================================================
  // FEED
  // ============================================================
  function followBtn(userId) {
    const f = state.following.has(userId);
    return `<button class="follow-btn ${f ? 'following' : ''}" data-act="follow-toggle" data-id="${esc(userId)}">${f ? 'A seguir' : 'Seguir'}</button>`;
  }
  function buildPostCard(post) {
    const media = mediaUrl(post.media_url || '');
    postCache.set(post.id, { content: post.content || '', media_url: media, user_id: post.user_id });
    const card = document.createElement('div');
    card.className = 'panel post'; card.id = 'post-' + post.id;
    const mine = post.user_id === me();
    const count = post.post_comments?.[0]?.count ?? 0;
    card.innerHTML = `
      <div class="post-head">
        <div style="display:flex;align-items:center;min-width:0">
          <span class="post-author" data-act="open-profile" data-id="${esc(post.user_id)}">@${esc(nameOf(post.user_id))}</span>
          ${mine ? '' : followBtn(post.user_id)}
        </div>
        <span class="post-date">📅 ${esc(fmtDate(post.created_at))}</span>
      </div>
      <div class="post-body">${linkify(post.content)}</div>
      ${media ? `<div class="post-media"><a href="${esc(media)}" target="_blank" rel="noopener noreferrer"><img src="${esc(media)}" alt="Imagem da publicação" loading="lazy" decoding="async" referrerpolicy="no-referrer"></a></div>` : ''}
      <div class="post-actions">
        <button class="ghost-btn" data-act="toggle-comments" data-post="${esc(post.id)}">💬 <b id="comment-count-${esc(post.id)}">${count}</b> Comentários</button>
        <button class="ghost-btn" data-act="share" data-post="${esc(post.id)}">🔗 Compartilhar</button>
      </div>
      <div id="comments-section-${esc(post.id)}" class="comments hidden">
        <div id="comments-list-${esc(post.id)}" class="comments-list"><small class="muted-s">A carregar comentários...</small></div>
        <div class="comment-form">
          <input type="text" class="field comment-input" id="comment-input-${esc(post.id)}" data-post="${esc(post.id)}" maxlength="1000" placeholder="Escreva um comentário...">
          <button class="primary" style="padding:6px 14px;font-size:12px" data-act="submit-comment" data-post="${esc(post.id)}">Comentar</button>
        </div>
      </div>`;
    return card;
  }
  async function loadPosts(reset = false) {
    const list = $('postsList'); if (!list) return;
    const token = ++feedToken;
    if (reset) { state.feedPage = 0; list.innerHTML = ''; }
    const from = state.feedPage * PAGE_SIZE;
    const { data: posts, error } = await sb.from('posts').select(POST_SELECT)
      .order('created_at', { ascending: false }).range(from, from + PAGE_SIZE - 1);
    if (token !== feedToken) return;
    if (error) { if (reset) list.innerHTML = '<p class="empty">Erro ao carregar o feed.</p>'; return; }
    await hydrate(posts.map((p) => p.user_id));
    if (token !== feedToken) return;
    if (reset && posts.length === 0) list.innerHTML = '<p class="empty">Nenhuma publicação ainda.</p>';
    posts.forEach((p) => { if (!$('post-' + p.id)) list.appendChild(buildPostCard(p)); });
    state.feedPage++;
    $('loadMorePostsBtn').classList.toggle('hidden', posts.length < PAGE_SIZE);
  }
  async function onNewPost(p) {
    if (!UUID_RE.test(p?.id || '') || $('post-' + p.id)) return;
    const { data } = await sb.from('posts').select(POST_SELECT).eq('id', p.id).maybeSingle();
    if (!data || $('post-' + p.id)) return;
    await hydrate([data.user_id]);
    $('postsList').querySelector('.empty')?.remove();
    $('postsList').prepend(buildPostCard(data));
  }
  async function createPost() {
    if (tooFast('post', 1500)) return;
    const btn = $('createPostBtn');
    const content = $('postContentInput').value.trim().slice(0, 2000);
    const typedUrl = $('postMediaInput').value.trim();
    let media = state.postFileUrl || null;
    if (!media && typedUrl) {
      media = mediaUrl(typedUrl);
      if (!media) { toast('Use o botão “Enviar Imagem”. Links externos não são aceitos.'); return; }
    }
    if (!content && !media) return;
    btn.disabled = true;
    const { data, error } = await sb.from('posts')
      .insert([{ user_id: me(), content, media_url: media, media_type: media ? 'image' : null }])
      .select(POST_SELECT).single();
    btn.disabled = false;
    if (error) { fail('Erro ao publicar:', error); return; }
    $('postContentInput').value = ''; $('postMediaInput').value = '';
    $('postFileInput').value = ''; state.postFileUrl = null;
    if (!$('post-' + data.id)) {
      await hydrate([data.user_id]);
      $('postsList').querySelector('.empty')?.remove();
      $('postsList').prepend(buildPostCard(data));
    }
  }
  async function toggleComments(postId) {
    if (!UUID_RE.test(postId)) return;
    const sec = $('comments-section-' + postId); if (!sec) return;
    const nowHidden = sec.classList.toggle('hidden');
    if (!nowHidden) loadComments(postId);
  }
  async function loadComments(postId) {
    const box = $('comments-list-' + postId); if (!box) return;
    const { data: comments, error } = await sb.from('post_comments')
      .select('id,user_id,content')
      .eq('post_id', postId).order('created_at', { ascending: true }).limit(100);
    if (error) { box.innerHTML = '<small class="muted-s">Erro ao carregar comentários.</small>'; return; }
    if (!comments.length) { box.innerHTML = '<small class="muted-s">Nenhum comentário ainda. Seja o primeiro!</small>'; return; }
    await hydrate(comments.map((c) => c.user_id));
    box.innerHTML = comments.map((c) => `
      <div class="comment">
        <div style="flex:1"><b class="accent">@${esc(nameOf(c.user_id))}</b>: <span>${linkify(c.content)}</span></div>
        ${c.user_id === me() ? `<button class="x-btn" style="font-size:11px" data-act="delete-comment" data-id="${esc(c.id)}" data-post="${esc(postId)}" aria-label="Excluir comentário">✕</button>` : ''}
      </div>`).join('');
  }
  async function submitComment(postId) {
    if (!UUID_RE.test(postId) || tooFast('comment', 1000)) return;
    const input = $('comment-input-' + postId);
    const content = input?.value.trim().slice(0, 1000); if (!content) return;
    input.value = '';
    const { error } = await sb.from('post_comments').insert([{ post_id: postId, user_id: me(), content }]);
    if (error) { fail('Erro ao enviar comentário:', error); input.value = content; return; }
    const counter = $('comment-count-' + postId);
    if (counter) counter.textContent = String((parseInt(counter.textContent, 10) || 0) + 1);
    loadComments(postId);
  }
  async function deleteComment(commentId, postId) {
    if (!UUID_RE.test(commentId) || !confirm('Deseja excluir este comentário?')) return;
    const { error } = await sb.from('post_comments').delete().eq('id', commentId).eq('user_id', me());
    if (error) { fail('Erro:', error); return; }
    const counter = $('comment-count-' + postId);
    if (counter) counter.textContent = String(Math.max(0, (parseInt(counter.textContent, 10) || 1) - 1));
    loadComments(postId);
  }

  // ---------- Seguir ----------
  async function loadFollowing() {
    const { data } = await sb.from('followers').select('following_id').eq('follower_id', me());
    state.following = new Set((data || []).map((f) => f.following_id));
  }
  async function toggleFollow(targetId) {
    if (!UUID_RE.test(targetId) || targetId === me() || tooFast('follow', 600)) return;
    if (state.following.has(targetId)) {
      const { error } = await sb.from('followers').delete().eq('follower_id', me()).eq('following_id', targetId);
      if (error) { fail('Erro:', error); return; }
      state.following.delete(targetId); toast('Deixou de seguir este utilizador.');
    } else {
      const { error } = await sb.from('followers').insert([{ follower_id: me(), following_id: targetId }]);
      if (error) { fail('Erro ao seguir utilizador:', error); return; }
      state.following.add(targetId);
      toast('Agora está a seguir este utilizador!');
    }
    const f = state.following.has(targetId);
    document.querySelectorAll('.follow-btn').forEach((b) => {
      if (b.dataset.id !== targetId) return;
      b.textContent = f ? 'A seguir' : 'Seguir'; b.classList.toggle('following', f);
    });
    document.querySelectorAll('.suggest-row').forEach((r) => { if (r.dataset.id === targetId) r.remove(); });
    const sugBox = $('suggestedUsersList');
    if (sugBox && !sugBox.querySelector('.suggest-row')) sugBox.innerHTML = '<p class="muted-s">Não há novas sugestões no momento. Já segue todos os utilizadores!</p>';
    if (isVisible('profileView')) loadFollowCounts();
  }

  // ---------- Perfil ----------
  async function followCounts(userId) {
    const [a, b] = await Promise.all([
      sb.from('followers').select('*', { count: 'exact', head: true }).eq('following_id', userId),
      sb.from('followers').select('*', { count: 'exact', head: true }).eq('follower_id', userId)
    ]);
    return { followers: a.count ?? 0, following: b.count ?? 0 };
  }
  async function loadFollowCounts() {
    const c = await followCounts(me());
    $('statFollowersCount').textContent = c.followers;
    $('statFollowingCount').textContent = c.following;
  }
  function avatarHtml(p, size = '') {
    const url = mediaUrl(p?.avatar_url || '');
    const name = p?.username || 'utilizador';
    return url
      ? `<img class="avatar-img ${esc(size)}" src="${esc(url)}" alt="Foto de @${esc(name)}" loading="lazy" decoding="async" referrerpolicy="no-referrer">`
      : `<div class="avatar ${esc(size)}">${esc(name.charAt(0).toUpperCase())}</div>`;
  }
  function renderProfileHeader() {
    const p = state.profile || {};
    $('profileAvatar').innerHTML = avatarHtml(p, 'xl');
    $('profileUsernameDisplay').textContent = '@' + (p.username || '');
    const bio = (p.bio || '').trim();
    $('profileBioDisplay').innerHTML = bio ? linkify(bio) : '<span class="muted-s">Adicione uma biografia em “Editar perfil”.</span>';
    $('profileEmailDisplay').textContent = state.user.email || '';
  }
  function loadProfileView() {
    renderProfileHeader();
    loadFollowCounts();
    loadMyPosts();
    loadSuggestions();
  }
  async function loadMyPosts() {
    const grid = $('profilePostsGrid');
    const { data, error, count } = await sb.from('posts')
      .select('id,content,media_url,created_at', { count: 'exact' })
      .eq('user_id', me()).order('created_at', { ascending: false }).limit(200);
    if (error) { grid.innerHTML = '<p class="empty ig-empty">Erro ao carregar as publicações.</p>'; return; }
    state.myPosts = data || [];
    $('statPostsCount').textContent = count ?? state.myPosts.length;
    renderMyPostsGrid();
  }
  function gridTextCard(p, imageFailed = false) {
    const text = (p.content || '').trim();
    const body = text
      ? `<p class="ig-text-body">${esc(text.slice(0, 220))}</p>`
      : `<p class="ig-text-body ig-text-empty">${imageFailed ? 'Imagem indisponível' : 'Publicação sem texto'}</p>`;
    return `<div class="ig-text"><span class="ig-text-icon" aria-hidden="true">${imageFailed ? '🖼' : '💬'}</span>${body}</div>`;
  }
  function renderMyPostsGrid() {
    const grid = $('profilePostsGrid');
    const posts = state.myPosts || [];
    if (!posts.length) {
      grid.innerHTML = '<p class="empty ig-empty">Você ainda não publicou nada. Compartilhe sua primeira dica no Feed!</p>';
      return;
    }
    grid.innerHTML = posts.map((p) => {
      const media = mediaUrl(p.media_url || '');
      const face = media
        ? `<img class="ig-img" src="${esc(media)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">`
        : gridTextCard(p);
      const caption = (p.content || '').trim();
      return `<div class="ig-tile${media ? '' : ' text'}" data-act="view-my-post" data-id="${esc(p.id)}" tabindex="0">
        <div class="ig-face">${face}</div>
        <div class="ig-overlay">
          ${caption ? `<p class="ig-caption">${esc(caption)}</p>` : ''}
          <button type="button" class="ig-del" data-act="delete-my-post" data-id="${esc(p.id)}" aria-label="Excluir publicação">🗑 Excluir</button>
        </div>
      </div>`;
    }).join('');
    grid.querySelectorAll('img.ig-img').forEach((img) => {
      const fallback = () => {
        const tile = img.closest('.ig-tile'); if (!tile) return;
        const post = (state.myPosts || []).find((x) => x.id === tile.dataset.id); if (!post) return;
        tile.classList.add('text');
        tile.querySelector('.ig-face').innerHTML = gridTextCard(post, true);
      };
      img.addEventListener('error', fallback, { once: true });
      if (img.complete && img.naturalWidth === 0) fallback();
    });
  }
  function openMyPost(id) {
    const p = (state.myPosts || []).find((x) => x.id === id); if (!p) return;
    const media = mediaUrl(p.media_url || '');
    openModal(`<div class="profile-modal" style="text-align:left">
      ${media ? `<img class="post-modal-img" src="${esc(media)}" alt="Publicação" decoding="async" referrerpolicy="no-referrer">` : ''}
      ${p.content ? `<div class="post-body">${linkify(p.content)}</div>` : ''}
      <small class="muted-s">📅 ${esc(fmtDate(p.created_at))}</small>
      <button class="btn-sm btn-red big" data-act="delete-my-post" data-id="${esc(p.id)}">🗑 Excluir publicação</button></div>`);
  }
  async function deleteMyPost(id) {
    if (!UUID_RE.test(id) || !confirm('Excluir esta publicação? Essa ação não pode ser desfeita.')) return;
    const { data, error } = await sb.from('posts').delete().eq('id', id).eq('user_id', me()).select('id');
    if (error || !data?.length) { fail('Erro ao excluir:', error || { code: '42501' }); return; }
    state.myPosts = (state.myPosts || []).filter((p) => p.id !== id);
    postCache.delete(id);
    $('post-' + id)?.remove();
    $('statPostsCount').textContent = String(Math.max(0, (parseInt($('statPostsCount').textContent, 10) || 1) - 1));
    renderMyPostsGrid();
    closeModal();
    toast('Publicação excluída.');
  }
  async function showFollowList(kind) {
    const followers = kind === 'followers';
    openModal(`<h2 class="modal-title">${followers ? 'Seguidores' : 'A seguir'}</h2>
      <div id="followListBox" class="stack lg scroll-box"><p class="muted-s">A carregar...</p></div>`);
    const col = followers ? 'follower_id' : 'following_id';
    const key = followers ? 'following_id' : 'follower_id';
    const { data: rel, error } = await sb.from('followers').select(col).eq(key, me()).limit(100);
    const box = $('followListBox'); if (!box) return;
    if (error) { box.innerHTML = '<p class="muted-s">Erro ao carregar a lista.</p>'; return; }
    const ids = (rel || []).map((r) => r[col]);
    if (!ids.length) {
      box.innerHTML = `<p class="muted-s">${followers ? 'Ainda ninguém te segue.' : 'Você ainda não segue ninguém.'}</p>`;
      return;
    }
    await hydrate(ids);
    box.innerHTML = ids.map((id) => `
      <div class="person-row">
        <div class="person-main">${avatarHtml(profileCache.get(id))}<b class="link-like" data-act="open-profile" data-id="${esc(id)}">@${esc(nameOf(id))}</b></div>
        ${id === me() ? '' : followBtn(id)}
      </div>`).join('');
  }

  // ---------- Editar perfil ----------
  let pendingAvatar = null;
  let removeAvatar = false;
  let avatarPreviewUrl = null;
  function openEditProfile() {
    pendingAvatar = null; removeAvatar = false;
    const p = state.profile || {};
    openModal(`<h2 class="modal-title">Editar perfil</h2>
      <div class="ep-avatar">
        <div id="epAvatarPreview">${avatarHtml(p, 'xl')}</div>
        <div class="ep-actions">
          <label class="upload-chip">📷 Alterar foto<input id="epAvatarInput" class="hidden" type="file" accept="image/jpeg,image/png,image/webp"></label>
          <button type="button" class="btn-secondary" data-act="remove-avatar">Remover foto</button>
        </div>
      </div>
      <label>Nome de utilizador<input id="epUsername" type="text" maxlength="30" value="${esc(p.username || '')}"></label>
      <label>Biografia <small class="muted-s" id="epBioCount"></small>
        <textarea id="epBio" rows="4" maxlength="160" placeholder="Fale um pouco sobre você e seus estudos...">${esc(p.bio || '')}</textarea></label>
      <button class="primary full" id="epSaveBtn" data-act="save-profile">Salvar alterações</button>`);
    $('epAvatarInput').addEventListener('change', async (e) => {
      const f = e.target.files[0]; if (!f) return;
      try { await validateFile(f, AVATAR_TYPES, MAX_AVATAR); }
      catch (err) { toast(uploadErr(err)); e.target.value = ''; return; }
      pendingAvatar = f; removeAvatar = false;
      if (avatarPreviewUrl) URL.revokeObjectURL(avatarPreviewUrl);
      avatarPreviewUrl = URL.createObjectURL(f);
      $('epAvatarPreview').innerHTML = `<img class="avatar-img xl" src="${esc(avatarPreviewUrl)}" alt="Pré-visualização">`;
    });
    const bio = $('epBio'), counter = $('epBioCount');
    const update = () => { counter.textContent = `${bio.value.length}/160`; };
    bio.addEventListener('input', update); update();
  }
  function clearAvatarChoice() {
    pendingAvatar = null; removeAvatar = true;
    $('epAvatarPreview').innerHTML = avatarHtml({ username: $('epUsername')?.value || state.profile?.username }, 'xl');
  }
  async function saveProfile() {
    const btn = $('epSaveBtn');
    const username = $('epUsername').value.trim().replace(/^@/, '').toLowerCase();
    const bio = $('epBio').value.trim().slice(0, 160);
    if (!USERNAME_RE.test(username)) {
      toast('Utilizador: 3 a 30 caracteres (letras, números, ponto ou _).'); return;
    }
    btn.disabled = true;
    try {
      let avatar_url = state.profile?.avatar_url || null;
      if (pendingAvatar) avatar_url = await uploadFile(pendingAvatar, 'avatars', AVATAR_TYPES, MAX_AVATAR);
      else if (removeAvatar) avatar_url = null;
      const { data, error } = await sb.from('profiles').update({ username, bio, avatar_url })
        .eq('id', me()).select('*').single();
      if (error) throw error;
      state.profile = data;
      profileCache.set(me(), { id: me(), username: data.username, avatar_url: data.avatar_url, bio: data.bio, is_pro: data.is_pro });
      renderProfileHeader();
      closeModal();
      toast('Perfil atualizado!');
    } catch (err) {
      toast(err?.code === '23505' ? 'Esse nome de utilizador já está em uso.' : 'Erro ao salvar: ' + uploadErr(err));
    } finally {
      const b = $('epSaveBtn'); if (b) b.disabled = false;
    }
  }

  // ---------- Sugestões para seguir ----------
  async function loadSuggestions() {
    const box = $('suggestedUsersList');
    let q = sb.from('public_profiles').select('id,username,avatar_url,bio').neq('id', me())
      .order('created_at', { ascending: false }).limit(20);
    const ids = [...state.following].filter((i) => UUID_RE.test(i)).slice(0, 100);
    if (ids.length) q = q.not('id', 'in', `(${ids.join(',')})`);
    const { data, error } = await q;
    if (error) { box.innerHTML = '<p class="muted-s">Erro ao carregar sugestões.</p>'; return; }
    if (!data.length) { box.innerHTML = '<p class="muted-s">Não há novas sugestões no momento. Já segue todos os utilizadores!</p>'; return; }
    data.forEach((u) => profileCache.set(u.id, u));
    box.innerHTML = data.map((u) => `
      <div class="person-row suggest-row" data-id="${esc(u.id)}">
        <div class="person-main">${avatarHtml(u)}
          <div><b class="link-like" data-act="open-profile" data-id="${esc(u.id)}">@${esc(u.username)}</b>
          <small>${esc((u.bio || '').slice(0, 60) || 'Membro da comunidade')}</small></div></div>
        <button class="primary" style="padding:6px 14px;font-size:12px" data-act="follow-toggle" data-id="${esc(u.id)}">Seguir</button>
      </div>`).join('');
  }
  async function openProfile(userId) {
    if (!UUID_RE.test(userId)) return;
    const { data: profile } = await sb.from('public_profiles').select('id,username,is_pro,bio,avatar_url').eq('id', userId).maybeSingle();
    if (!profile) { toast('Perfil não encontrado.'); return; }
    profileCache.set(profile.id, profile);
    const counts = await followCounts(userId);
    const { count: postsCount } = await sb.from('posts').select('*', { count: 'exact', head: true }).eq('user_id', userId);
    let action = '';
    if (userId !== me()) {
      const [{ data: req }, { data: blk }] = await Promise.all([
        sb.from('contact_requests').select('id,sender_id,status')
          .or(`and(sender_id.eq.${me()},receiver_id.eq.${userId}),and(sender_id.eq.${userId},receiver_id.eq.${me()})`)
          .maybeSingle(),
        sb.from('blocks').select('blocked_id').eq('blocker_id', me()).eq('blocked_id', userId).maybeSingle()
      ]);
      const name = esc(profile.username);
      const blocked = !!blk;
      if (blocked) {
        action = '<p class="muted-s" style="margin:0">Você bloqueou este utilizador.</p>';
      } else if (!req) {
        action = `<button class="primary" data-act="send-contact" data-id="${esc(userId)}" data-name="${name}">📩 Enviar Convite de Contato</button>`;
      } else if (req.status === 'pending') {
        action = req.sender_id === me()
          ? '<button class="btn-sm btn-slate big" disabled>⏳ Convite Pendente</button>'
          : `<div style="display:flex;gap:8px"><button class="primary" style="flex:1" data-act="respond-request" data-id="${esc(req.id)}" data-status="accepted" data-close="1">Aceitar convite</button>
             <button class="btn-sm btn-red big" style="flex:1" data-act="respond-request" data-id="${esc(req.id)}" data-status="rejected" data-close="1">Recusar</button></div>`;
      } else if (req.status === 'accepted') {
        action = `<button class="primary" data-act="open-dm-modal" data-id="${esc(userId)}" data-name="${name}">💬 Abrir Chat Privado</button>`;
      } else {
        action = `<button class="primary" data-act="send-contact" data-id="${esc(userId)}" data-name="${name}" data-resend="${esc(req.id)}">📩 Enviar Novo Convite</button>`;
      }
      action += `<button class="btn-sm btn-slate big" data-act="block-user" data-id="${esc(userId)}" data-blocked="${blocked ? 1 : 0}">${blocked ? '✅ Desbloquear' : '🚫 Bloquear'}</button>`;
    }
    openModal(`<div class="profile-modal">
      <div style="display:flex;justify-content:center">${avatarHtml(profile, 'lg')}</div>
      <h2>@${esc(profile.username)}</h2>
      ${profile.bio ? `<p class="ig-bio" style="margin:0">${linkify(profile.bio)}</p>` : ''}
      <p class="muted-s" style="margin:0">Plano: <b>${profile.is_pro ? 'PRO' : 'Grátis'}</b></p>
      <div class="counts"><div><b>${postsCount ?? 0}</b><br><small>Publicações</small></div><div><b>${counts.followers}</b><br><small>Seguidores</small></div><div><b>${counts.following}</b><br><small>A seguir</small></div></div>
      ${action}</div>`);
  }
  async function toggleBlock(targetId, isBlocked) {
    if (!UUID_RE.test(targetId) || targetId === me()) return;
    if (!isBlocked && !confirm('Bloquear este utilizador? Ele não poderá te enviar mensagens nem convites.')) return;
    const q = isBlocked
      ? sb.from('blocks').delete().eq('blocker_id', me()).eq('blocked_id', targetId)
      : sb.from('blocks').insert([{ blocker_id: me(), blocked_id: targetId }]);
    const { error } = await q;
    if (error) { fail('Erro:', error); return; }
    closeModal(); toast(isBlocked ? 'Utilizador desbloqueado.' : 'Utilizador bloqueado.');
    if (isVisible('messagesView')) refreshDmSidebar();
  }
  async function loadNotifications() {
    const box = $('notificationsList');
    const { data, error } = await sb.from('notifications')
      .select('id,type,created_at,actor_id')
      .eq('user_id', me()).order('created_at', { ascending: false }).limit(50);
    if (error) { box.innerHTML = '<p class="muted-s pad">Erro ao carregar notificações.</p>'; return; }
    if (!data.length) { box.innerHTML = '<p class="muted-s pad">Nenhuma notificação por enquanto.</p>'; return; }
    await hydrate(data.map((n) => n.actor_id));
    box.innerHTML = data.map((n) => `
      <div class="notif"><b class="accent link-like" data-act="open-profile" data-id="${esc(n.actor_id)}">@${esc(nameOf(n.actor_id))}</b>
      <span>${esc(NOTIF_TEXT[n.type] || 'teve uma atividade no teu perfil.')}</span><div class="meta">📅 ${esc(fmtDateTime(n.created_at))}</div></div>`).join('');
  }

  // ============================================================
  // MATÉRIAS, TAREFAS, CONTEÚDOS
  // ============================================================
  async function loadSubjects() {
    const nav = $('subjectNav'), cards = $('subjectCards');
    const { data, error } = await sb.from('subjects').select('id,name').eq('user_id', me()).order('created_at');
    state.subjects = error ? [] : (data || []);
    if (!state.subjects.length) {
      nav.innerHTML = '<small class="muted-s" style="padding:6px 12px;display:block">Nenhuma matéria</small>';
      cards.innerHTML = '<p class="muted-s">Nenhuma matéria cadastrada.</p>';
      return;
    }
    nav.innerHTML = state.subjects.map((s) =>
      `<button class="side-action" data-act="open-subject" data-id="${esc(s.id)}">📓 ${esc(s.name)}</button>`).join('');
    cards.innerHTML = state.subjects.map((s) =>
      `<div class="subject-card" data-act="open-subject" data-id="${esc(s.id)}"><b>${esc(s.name)}</b><small>Ver anotações e tarefas</small></div>`).join('');
  }
  async function createSubject() {
    const name = (prompt('Nome da Matéria (ex: Matemática, Física):') || '').trim().slice(0, 80);
    if (!name || tooFast('subject', 800)) return;
    const { error } = await sb.from('subjects').insert([{ user_id: me(), name }]);
    if (error) { fail('Erro ao criar matéria:', error); return; }
    await loadSubjects(); loadDashboardStats();
  }
  function openSubject(id) {
    if (!UUID_RE.test(id)) return;
    const sub = state.subjects.find((s) => s.id === id); if (!sub) return;
    dropChan('group'); dropChan('dm');
    state.subjectId = id; setActiveNav(null); showView('subjectView');
    $('breadcrumb').textContent = '📓 ' + sub.name;
    $('subjectTitle').textContent = sub.name;
    $('notes').maxLength = MAX_NOTES;
    $('notes').value = '';
    sb.from('subjects').select('notes').eq('id', id).eq('user_id', me()).maybeSingle().then(({ data }) => {
      if (state.subjectId === id) $('notes').value = data?.notes || '';
    });
    loadSubjectTasks(id); loadSubjectContents(id);
    setChan('subject', sb.channel('subject-' + id)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'subject_contents', filter: `subject_id=eq.${id}` },
        () => loadSubjectContents(id))
      .subscribe());
  }
  async function saveNotes() {
    if (!state.subjectId) return;
    const notes = $('notes').value.slice(0, MAX_NOTES);
    const { error } = await sb.from('subjects').update({ notes }).eq('id', state.subjectId).eq('user_id', me());
    if (error) fail('Erro ao salvar:', error); else toast('Anotações salvas com sucesso!');
  }
  async function deleteSubject() {
    if (!state.subjectId || !confirm('Deseja excluir esta matéria? As tarefas e arquivos dela também serão removidos.')) return;
    const { error } = await sb.from('subjects').delete().eq('id', state.subjectId).eq('user_id', me());
    if (error) { fail('Erro:', error); return; }
    await loadSubjects(); navigate('dashboard');
  }
  async function createTask(subjectId = null) {
    const title = (prompt('Nome da prova, lembrete ou tarefa:') || '').trim().slice(0, 200);
    if (!title) return;
    const raw = prompt('Data de entrega (AAAA-MM-DD):', localDate());
    if (raw === null) return;
    const due = raw.trim();
    if (due && !isValidDate(due)) { toast('Data inválida. Use AAAA-MM-DD.'); return; }
    if (tooFast('task', 600)) return;
    const { error } = await sb.from('tasks').insert([{ user_id: me(), subject_id: subjectId, title, due_date: due || null }]);
    if (error) { fail('Erro ao criar tarefa:', error); return; }
    refreshTasks();
  }
  function refreshTasks() {
    loadTasks();
    if (isVisible('allTasksView')) loadAllTasksView();
    if (isVisible('subjectView') && state.subjectId) loadSubjectTasks(state.subjectId);
    if (isVisible('dashboard')) loadDashboardStats();
  }
  async function toggleTask(id, done) {
    if (!UUID_RE.test(id)) return;
    const { error } = await sb.from('tasks').update({ completed: !done }).eq('id', id).eq('user_id', me());
    if (error) fail('Erro:', error); else refreshTasks();
  }
  async function deleteTask(id) {
    if (!UUID_RE.test(id) || !confirm('Deseja excluir esta tarefa?')) return;
    const { error } = await sb.from('tasks').delete().eq('id', id).eq('user_id', me());
    if (error) fail('Erro:', error); else refreshTasks();
  }
  async function loadSubjectTasks(subjectId) {
    const box = $('tasks');
    const { data: tasks } = await sb.from('tasks').select('*').eq('subject_id', subjectId)
      .eq('user_id', me()).order('due_date', { ascending: true, nullsFirst: false });
    if (state.subjectId !== subjectId) return;
    if (!tasks?.length) { box.innerHTML = '<small class="muted-s">Nenhuma tarefa pendente.</small>'; return; }
    box.innerHTML = tasks.map((t) => `
      <div class="list-row">
        <button class="check ${t.completed ? 'done' : ''}" data-act="toggle-task" data-id="${esc(t.id)}" data-done="${t.completed ? 1 : 0}" aria-label="Concluir tarefa"></button>
        <span class="grow wrap"><b class="${t.completed ? 'line-through' : ''}">${esc(t.title)}</b> <small class="accent">(${esc(t.due_date || 'Sem data')})</small></span>
        <button class="x-btn" data-act="delete-task" data-id="${esc(t.id)}" aria-label="Excluir tarefa">✕</button>
      </div>`).join('');
  }
  async function loadTasks() {
    const box = $('upcoming');
    const { data: tasks } = await sb.from('tasks').select('id,title,due_date').eq('user_id', me())
      .eq('completed', false).order('due_date', { ascending: true, nullsFirst: false }).limit(5);
    if (!tasks?.length) { box.innerHTML = '<p class="muted-s">Nenhuma tarefa agendada.</p>'; return; }
    box.innerHTML = tasks.map((t) => `
      <div class="list-row"><div class="grow wrap"><b>${esc(t.title)}</b></div><span class="accent shrink">${esc(t.due_date || '')}</span></div>`).join('');
  }
  async function loadAllTasksView() {
    const box = $('globalTasksList');
    const { data: tasks, error } = await sb.from('tasks').select('*').eq('user_id', me())
      .order('due_date', { ascending: true, nullsFirst: false });
    if (error || !tasks?.length) { box.innerHTML = '<p class="muted-s pad">Nenhuma prova ou tarefa registada.</p>'; return; }
    box.innerHTML = tasks.map((t) => `
      <div class="panel task-card">
        <button class="check ${t.completed ? 'done' : ''}" data-act="toggle-task" data-id="${esc(t.id)}" data-done="${t.completed ? 1 : 0}" aria-label="Concluir tarefa"></button>
        <div class="grow wrap"><h3 class="${t.completed ? 'line-through' : ''}">${esc(t.title)}</h3>
          <p>Data de Entrega / Prova: <b>${esc(t.due_date || 'Não definida')}</b></p></div>
        <button class="btn-sm btn-red big" data-act="delete-task" data-id="${esc(t.id)}">Excluir</button>
      </div>`).join('');
  }
  async function loadDashboardStats() {
    const box = $('stats'); if (!box) return;
    const { data } = await sb.from('tasks').select('completed,due_date').eq('user_id', me());
    const tasks = data || [];
    const today = localDate(), week = localDate(new Date(Date.now() + 7 * 864e5));
    const pending = tasks.filter((t) => !t.completed);
    const soon = pending.filter((t) => t.due_date && t.due_date >= today && t.due_date <= week).length;
    const stat = (n, l) => `<div class="stat"><div class="number">${n}</div><small>${l}</small></div>`;
    box.innerHTML = stat(state.subjects.length, 'Matérias') + stat(pending.length, 'Tarefas pendentes')
      + stat(tasks.length - pending.length, 'Concluídas') + stat(soon, 'Nos próximos 7 dias');
  }
  function loadDashboard() { loadSubjects().then(loadDashboardStats); loadTasks(); }
  function openQuickNote() {
    if (!state.subjects.length) { toast('Crie uma matéria primeiro.'); return; }
    openModal(`<h2 class="modal-title">Nova anotação</h2>
      <label>Matéria<select id="qnSubject">${state.subjects.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('')}</select></label>
      <label>Anotação<textarea id="qnText" rows="6" maxlength="5000"></textarea></label>
      <button class="primary full" data-act="save-quick-note">Salvar anotação</button>`);
  }
  async function saveQuickNote() {
    const id = $('qnSubject').value, text = $('qnText').value.trim();
    if (!text || !UUID_RE.test(id)) return;
    const { data } = await sb.from('subjects').select('notes').eq('id', id).eq('user_id', me()).maybeSingle();
    const notes = ((data?.notes || '') + (data?.notes ? '\n\n' : '') + text).slice(0, MAX_NOTES);
    const { error } = await sb.from('subjects').update({ notes }).eq('id', id).eq('user_id', me());
    if (error) { fail('Erro:', error); return; }
    closeModal(); toast('Anotação adicionada à matéria!');
    if (state.subjectId === id) $('notes').value = notes;
  }
  async function addLink() {
    if (!state.subjectId) return;
    const title = (prompt('Título do link ou vídeo:') || '').trim().slice(0, 150);
    const url = safeUrl(prompt('URL (link do site ou vídeo):') || '');
    if (!title || !url || url.length > 2048) { toast('Informe um título e uma URL válida (http/https).'); return; }
    const isVideo = /youtube\.com|youtu\.be|vimeo\.com/i.test(url);
    const { error } = await sb.from('subject_contents').insert([
      { subject_id: state.subjectId, user_id: me(), title, type: isVideo ? 'video' : 'link', url, content: title }]);
    if (error) fail('Erro:', error); else loadSubjectContents(state.subjectId);
  }
  async function uploadSubjectFile(file) {
    if (!file || !state.subjectId || tooFast('upload', 1000)) return;
    try {
      toast('A enviar arquivo...');
      const url = await uploadFile(file, 'subjects', [...IMG_TYPES, ...VID_TYPES, ...DOC_TYPES]);
      const type = file.type.startsWith('image/') ? 'image' : 'file';
      const { error } = await sb.from('subject_contents').insert([
        { subject_id: state.subjectId, user_id: me(), title: file.name.slice(0, 150), type, url, content: file.name.slice(0, 150) }]);
      if (error) throw error;
      toast('Arquivo enviado com sucesso!'); loadSubjectContents(state.subjectId);
    } catch (err) { toast('Erro ao enviar arquivo: ' + uploadErr(err)); }
  }
  async function loadSubjectContents(subjectId) {
    const { data: contents } = await sb.from('subject_contents').select('*').eq('subject_id', subjectId)
      .eq('user_id', me()).order('created_at', { ascending: true });
    if (state.subjectId !== subjectId) return;
    const links = (contents || []).filter((c) => c.type === 'link' || c.type === 'video');
    const files = (contents || []).filter((c) => c.type === 'file' || c.type === 'image');
    $('links').innerHTML = links.length ? links.map((l) => `
      <div class="list-row"><a class="link grow wrap" style="text-decoration:none" href="${esc(safeUrl(l.url))}" target="_blank" rel="noopener noreferrer">🔗 ${esc(l.title)}</a>
      <button class="x-btn" data-act="delete-content" data-id="${esc(l.id)}" aria-label="Excluir">✕</button></div>`).join('')
      : '<small class="muted-s">Nenhum link adicionado.</small>';
    $('files').innerHTML = files.length ? files.map((f) => {
      const url = esc(safeUrl(f.url));
      const img = mediaUrl(f.url);
      const preview = f.type === 'image' && img
        ? `<div class="file-head"><span class="wrap">🖼 ${esc(f.title)}</span><a class="link" style="text-decoration:none;font-size:12px" href="${url}" target="_blank" rel="noopener noreferrer">🔍 Abrir original</a></div>
           <div class="thumb"><a href="${url}" target="_blank" rel="noopener noreferrer"><img src="${esc(img)}" alt="${esc(f.title)}" loading="lazy" decoding="async" referrerpolicy="no-referrer"></a></div>`
        : `<a class="link wrap" style="text-decoration:none" href="${url}" target="_blank" rel="noopener noreferrer">📄 ${esc(f.title)} (Baixar/Ver)</a>`;
      return `<div class="list-row file-preview"><div class="grow">${preview}</div><button class="x-btn" data-act="delete-content" data-id="${esc(f.id)}" aria-label="Excluir">✕</button></div>`;
    }).join('') : '<small class="muted-s">Nenhum arquivo enviado.</small>';
  }
  async function deleteContent(id) {
    if (!UUID_RE.test(id) || !confirm('Deseja excluir este item?')) return;
    const { error } = await sb.from('subject_contents').delete().eq('id', id).eq('user_id', me());
    if (error) fail('Erro:', error); else if (state.subjectId) loadSubjectContents(state.subjectId);
  }

  // ============================================================
  // BOLHAS DE CHAT (grupos e DMs)
  // ============================================================
  function createBubble(msg, mine, author) {
    const div = document.createElement('div');
    div.className = 'bubble' + (mine ? ' me' : '');
    div.dataset.id = msg.id;
    const url = mediaUrl(msg.media_url || '');
    let media = '';
    if (url) {
      const isVideo = msg.media_type === 'video' || /\.(mp4|webm)(\?|$)/i.test(url);
      media = isVideo
        ? `<div class="bubble-media"><video src="${esc(url)}" controls preload="metadata"></video></div>`
        : `<div class="bubble-media"><a href="${esc(url)}" target="_blank" rel="noopener noreferrer"><img src="${esc(url)}" alt="Imagem enviada" loading="lazy" decoding="async" referrerpolicy="no-referrer"></a></div>`;
    }
    div.innerHTML = (author ? `<div class="bubble-author">@${esc(author)}</div>` : '')
      + (msg.content ? `<div>${linkify(msg.content)}</div>` : '') + media;
    return div;
  }
  function appendBubble(container, msg, mine, author) {
    if (!container || !msg?.id || [...container.children].some((c) => c.dataset?.id === msg.id)) return;
    container.querySelector('.empty')?.remove();
    container.appendChild(createBubble(msg, mine, author));
    container.scrollTop = container.scrollHeight;
  }

  // ============================================================
  // GRUPOS (só membros veem; só o dono convida contatos aceitos)
  // ============================================================
  async function loadGroups() {
    dropChan('group'); state.groupId = null;
    $('groupChat').classList.add('hidden'); $('groupsList').classList.remove('hidden');
    const box = $('groupsList');
    const [g, m] = await Promise.all([
      sb.from('groups').select('id,name,user_id').order('created_at', { ascending: false }),
      sb.from('group_members').select('group_id').eq('user_id', me())
    ]);
    if (g.error) { box.innerHTML = '<p class="muted-s pad">Erro ao carregar os grupos.</p>'; return; }
    state.groups = g.data || [];
    state.myGroups = new Set((m.data || []).map((x) => x.group_id));
    if (!state.groups.length) { box.innerHTML = '<p class="muted-s pad">Você ainda não participa de nenhum grupo. Crie o primeiro acima ou peça um convite!</p>'; return; }
    box.innerHTML = state.groups.map((gr) => `
      <div class="panel group-card" data-act="enter-group" data-id="${esc(gr.id)}">
        <div class="row"><div class="grow"><h3>👥 ${esc(gr.name)}</h3>
          <p>Clique para abrir a sala de aula / chat do grupo.</p></div>
        <button class="primary" style="padding:6px 14px;font-size:12px" data-act="enter-group" data-id="${esc(gr.id)}">Abrir Grupo</button></div>
      </div>`).join('');
  }
  async function createGroup() {
    const name = (prompt('Nome do Grupo de Estudo:') || '').trim().slice(0, 80);
    if (!name || tooFast('group', 1500)) return;
    const { error } = await sb.from('groups').insert([{ user_id: me(), name }]);
    if (error) { fail('Erro ao criar grupo:', error); return; }
    loadGroups();
  }
  function renderGroupTools(group) {
    $('inviteMemberBtn')?.remove();
    if (group.user_id !== me()) return;
    const head = document.querySelector('#groupChat .chat-head'); if (!head) return;
    const b = document.createElement('button');
    b.id = 'inviteMemberBtn'; b.type = 'button'; b.className = 'btn-secondary';
    b.dataset.act = 'invite-member'; b.textContent = '➕ Convidar contato';
    head.appendChild(b);
  }
  async function openInviteMember() {
    const gid = state.groupId;
    const group = state.groups.find((g) => g.id === gid);
    if (!group || group.user_id !== me()) return;
    openModal(`<h2 class="modal-title">Convidar para o grupo</h2>
      <div id="inviteBox" class="stack lg scroll-box"><p class="muted-s">A carregar...</p></div>`);
    const uid = me();
    const [acc, mem] = await Promise.all([
      sb.from('contact_requests').select('sender_id,receiver_id').eq('status', 'accepted')
        .or(`sender_id.eq.${uid},receiver_id.eq.${uid}`),
      sb.from('group_members').select('user_id').eq('group_id', gid)
    ]);
    const inGroup = new Set((mem.data || []).map((x) => x.user_id));
    const ids = (acc.data || []).map((r) => (r.sender_id === uid ? r.receiver_id : r.sender_id)).filter((i) => !inGroup.has(i));
    await hydrate(ids);
    const box = $('inviteBox'); if (!box) return;
    box.innerHTML = ids.length ? ids.map((id) => `
      <div class="person-row"><div class="person-main">${avatarHtml(profileCache.get(id))}<b>@${esc(nameOf(id))}</b></div>
      <button class="primary" style="padding:6px 14px;font-size:12px" data-act="add-member" data-id="${esc(id)}">Adicionar</button></div>`).join('')
      : '<p class="muted-s">Nenhum contato disponível para adicionar.</p>';
  }
  async function addMember(userId) {
    if (!UUID_RE.test(userId) || !state.groupId || tooFast('member', 600)) return;
    const { error } = await sb.from('group_members').insert([{ group_id: state.groupId, user_id: userId }]);
    if (error) { fail('Erro ao adicionar membro:', error); return; }
    toast('Membro adicionado!'); openInviteMember();
  }
  async function enterGroup(id) {
    if (!UUID_RE.test(id)) return;
    const group = state.groups.find((g) => g.id === id); if (!group) return;
    if (!state.myGroups.has(id)) { toast('Você não é membro deste grupo.'); return; }
    state.groupId = id; state.groupFile = null;
    $('groupFileReady').classList.add('hidden');
    $('groupsList').classList.add('hidden'); $('groupChat').classList.remove('hidden');
    $('groupChatTitle').textContent = '👥 ' + group.name;
    renderGroupTools(group);
    const box = $('chatMessages');
    box.innerHTML = '<p class="muted-s center">A carregar mensagens...</p>';
    const { data, error } = await sb.from('group_messages').select('id,user_id,content,media_url,media_type,created_at')
      .eq('group_id', id).order('created_at', { ascending: false }).limit(200);
    if (state.groupId !== id) return;
    if (error) { box.innerHTML = '<p class="muted-s center">Erro ao carregar mensagens.</p>'; return; }
    await hydrate(data.map((m) => m.user_id));
    box.innerHTML = '';
    if (!data.length) box.innerHTML = '<p class="empty" style="margin:auto">Nenhuma mensagem neste grupo ainda. Seja o primeiro a participar!</p>';
    data.reverse().forEach((m) => appendBubble(box, m, m.user_id === me(), nameOf(m.user_id)));
    setChan('group', sb.channel('group-' + id)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'group_messages', filter: `group_id=eq.${id}` },
        async (payload) => {
          const author = await usernameOf(payload.new.user_id);
          appendBubble($('chatMessages'), payload.new, payload.new.user_id === me(), author);
        }).subscribe());
  }
  async function sendGroupMessage() {
    if (!state.groupId || tooFast('gmsg', 500)) return;
    const input = $('chatInput');
    const content = input.value.trim().slice(0, 2000);
    const file = state.groupFile;
    if (!content && !file) return;
    input.value = ''; state.groupFile = null; $('groupFileReady').classList.add('hidden');
    const { error } = await sb.from('group_messages').insert([{
      group_id: state.groupId, user_id: me(), content,
      media_url: file?.url || null, media_type: file?.type || null
    }]);
    if (error) {
      fail('Erro ao enviar mensagem:', error);
      input.value = content; state.groupFile = file; if (file) $('groupFileReady').classList.remove('hidden');
    }
  }
  async function handleGroupFile(e) {
    const file = e.target.files[0]; e.target.value = '';
    if (!file) return;
    try {
      toast('A carregar ficheiro para a aula online...');
      const url = await uploadFile(file, 'groups', [...IMG_TYPES, ...VID_TYPES]);
      state.groupFile = { url, type: file.type.startsWith('video/') ? 'video' : 'image' };
      $('groupFileReady').classList.remove('hidden');
      toast(state.groupFile.type === 'video' ? '📹 Vídeo pronto para enviar!' : '🖼 Imagem pronta para enviar!');
    } catch (err) { toast('Erro ao enviar mídia: ' + uploadErr(err)); }
  }

  // ---------- Compartilhar post ----------
  async function openShare(postId) {
    if (!UUID_RE.test(postId)) return;
    const { data } = await sb.from('group_members').select('groups(id,name)').eq('user_id', me());
    const groups = (data || []).map((x) => x.groups).filter(Boolean);
    const snippet = (postCache.get(postId)?.content || '').slice(0, 80);
    openModal(`<h2 class="modal-title">📤 Compartilhar Publicação</h2>
      <p class="muted-s" style="background:var(--field);padding:10px;border-radius:8px;border:1px solid var(--line)">"${esc(snippet)}${snippet.length >= 80 ? '...' : ''}"</p>
      <label>ENVIAR PARA GRUPO DE ESTUDOS
        <input type="text" id="groupSearchInput" placeholder="🔍 Pesquisar grupo..." autocomplete="off"></label>
      <div class="stack" style="max-height:140px;overflow-y:auto">
        ${groups.length ? groups.map((g) => `<div class="share-item" data-name="${esc(g.name.toLowerCase())}" data-act="share-group" data-group="${esc(g.id)}" data-post="${esc(postId)}" data-gname="${esc(g.name)}">
          <span>👥 ${esc(g.name)}</span><span class="share-tag">Enviar</span></div>`).join('')
          : '<p class="muted-s center">Você ainda não participa de nenhum grupo.</p>'}
      </div>
      <button class="primary full" style="margin-top:14px" data-act="copy-link" data-post="${esc(postId)}">🔗 Copiar Link da Publicação</button>`);
  }
  async function sendPostToGroup(groupId, postId, groupName) {
    if (!UUID_RE.test(groupId) || !UUID_RE.test(postId) || tooFast('share', 1000)) return;
    const post = postCache.get(postId); if (!post) return;
    const link = `${location.origin}${location.pathname}#post-${postId}`;
    const content = `📢 [POST COMPARTILHADO]\n"${post.content.slice(0, 300)}"\n${link}`;
    const { error } = await sb.from('group_messages').insert([{
      group_id: groupId, user_id: me(), content,
      media_url: post.media_url || null, media_type: post.media_url ? 'image' : null
    }]);
    if (error) { fail('❌ Erro ao enviar post para o grupo:', error); return; }
    closeModal(); toast(`✅ Publicação enviada para o grupo "${groupName}"!`);
  }
  function copyPostLink(postId) {
    const url = `${location.origin}${location.pathname}#post-${postId}`;
    (navigator.clipboard?.writeText(url) || Promise.reject()).then(
      () => toast('🔗 Link da publicação copiado!'), () => toast('Não foi possível copiar: ' + url));
    closeModal();
  }

  // ============================================================
  // MENSAGENS PRIVADAS E CONVITES
  // ============================================================
  function openMessagesView() {
    state.dmUserId = null;
    $('dmChatBox').classList.add('hidden'); $('dmPlaceholder').classList.remove('hidden');
    refreshDmSidebar();
  }
  async function refreshDmSidebar() {
    const uid = me();
    const [acc, pend] = await Promise.all([
      sb.from('contact_requests').select('sender_id,receiver_id').eq('status', 'accepted')
        .or(`sender_id.eq.${uid},receiver_id.eq.${uid}`),
      sb.from('contact_requests').select('id,sender_id').eq('receiver_id', uid).eq('status', 'pending')
    ]);
    const friendIds = (acc.data || []).map((r) => (r.sender_id === uid ? r.receiver_id : r.sender_id));
    const pending = pend.data || [];
    await hydrate([...friendIds, ...pending.map((r) => r.sender_id)]);
    $('pendingRequestsContainer').innerHTML = pending.length ? pending.map((r) => `
      <div class="person-row" style="display:block"><b>@${esc(nameOf(r.sender_id))}</b> quer conversar.
        <div style="display:flex;gap:6px;margin-top:8px">
          <button class="primary" style="flex:1;padding:4px;font-size:11px" data-act="respond-request" data-id="${esc(r.id)}" data-status="accepted">Aceitar</button>
          <button class="btn-sm btn-red" style="flex:1" data-act="respond-request" data-id="${esc(r.id)}" data-status="rejected">Recusar</button>
        </div></div>`).join('') : '<small class="muted-s">Nenhum convite pendente.</small>';
    $('friendsListContainer').innerHTML = friendIds.length ? friendIds.map((id) => `
      <div class="person-row click" data-act="open-dm" data-id="${esc(id)}" data-name="${esc(nameOf(id))}"><b>@${esc(nameOf(id))}</b></div>`).join('')
      : '<small class="muted-s">Sem contactos aceites. Pesquise alguém acima para enviar convite!</small>';
  }
  async function searchUsers() {
    const box = $('searchResultsContainer');
    const q = $('userSearchInput').value.trim().replace(/^@/, '').toLowerCase().slice(0, 30);
    if (q.length < 2) { box.innerHTML = ''; return; }
    const safe = q.replace(/[\\%_]/g, (m) => '\\' + m);
    const { data } = await sb.from('public_profiles').select('id,username,avatar_url,bio,is_pro')
      .neq('id', me()).ilike('username', `%${safe}%`).limit(5);
    (data || []).forEach((p) => profileCache.set(p.id, p));
    box.innerHTML = data?.length ? data.map((p) => `
      <div class="person-row click" data-act="open-profile" data-id="${esc(p.id)}"><b>@${esc(p.username)}</b>
      <span class="accent" style="font-size:11px">Ver Perfil</span></div>`).join('')
      : '<small class="muted-s">Nenhum utilizador encontrado.</small>';
  }
  async function sendContactRequest(targetId, name, resendId) {
    if (!UUID_RE.test(targetId) || tooFast('contact', 1500)) return;
    if (resendId && UUID_RE.test(resendId)) await sb.from('contact_requests').delete().eq('id', resendId);
    const { error } = await sb.from('contact_requests').insert([{ sender_id: me(), receiver_id: targetId, status: 'pending' }]);
    if (error) {
      toast(error.code === '23505' ? 'Já existe um convite ou contato com este utilizador.' : 'Erro ao enviar convite: ' + errMsg(error));
      return;
    }
    toast(`✅ Convite de contacto enviado para @${name}!`); closeModal();
  }
  async function respondRequest(id, status, closeAfter) {
    if (!UUID_RE.test(id) || !['accepted', 'rejected'].includes(status)) return;
    const { error } = await sb.from('contact_requests').update({ status }).eq('id', id).eq('receiver_id', me());
    if (error) { fail('Erro ao responder convite:', error); return; }
    if (closeAfter) closeModal();
    toast(status === 'accepted' ? 'Convite aceito!' : 'Convite recusado.');
    if (isVisible('messagesView')) refreshDmSidebar();
  }
  async function openDm(targetId, name) {
    if (!UUID_RE.test(targetId)) return;
    state.dmUserId = targetId;
    $('dmPlaceholder').classList.add('hidden'); $('dmChatBox').classList.remove('hidden');
    $('dmChatTitle').textContent = '💬 Conversa com @' + name;
    const box = $('dmMessagesList');
    box.innerHTML = '<p class="muted-s center">A carregar mensagens...</p>';
    const uid = me();
    const { data, error } = await sb.from('direct_messages').select('id,sender_id,receiver_id,content,media_url,media_type,created_at')
      .or(`and(sender_id.eq.${uid},receiver_id.eq.${targetId}),and(sender_id.eq.${targetId},receiver_id.eq.${uid})`)
      .order('created_at', { ascending: false }).limit(200);
    if (state.dmUserId !== targetId) return;
    if (error) { box.innerHTML = '<p class="muted-s center">Erro ao carregar mensagens.</p>'; return; }
    box.innerHTML = '';
    if (!data.length) box.innerHTML = '<p class="empty" style="margin:auto">Nenhuma mensagem privada ainda. Comece a conversar!</p>';
    data.reverse().forEach((m) => appendBubble(box, m, m.sender_id === uid));
    const onMsg = (p) => {
      const m = p.new;
      if ((m.sender_id === uid && m.receiver_id === targetId) || (m.sender_id === targetId && m.receiver_id === uid)) {
        appendBubble($('dmMessagesList'), m, m.sender_id === uid);
      }
    };
    setChan('dm', sb.channel(`dm-${uid}-${targetId}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'direct_messages', filter: `receiver_id=eq.${uid}` }, onMsg)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'direct_messages', filter: `sender_id=eq.${uid}` }, onMsg)
      .subscribe());
  }
  async function sendDm() {
    if (!state.dmUserId || tooFast('dm', 500)) return;
    const input = $('dmInput');
    const content = input.value.trim().slice(0, 2000); if (!content) return;
    input.value = '';
    const { error } = await sb.from('direct_messages').insert([{ sender_id: me(), receiver_id: state.dmUserId, content }]);
    if (error) { fail('Erro ao enviar mensagem:', error); input.value = content; }
  }

  // ============================================================
  // ADMIN — toda ação passa por RPC que valida o admin no banco
  // ============================================================
  function renderAdmin() {
    if (state.profile?.role !== 'admin') { toast('Acesso restrito a administradores.'); navigate('feedView'); return; }
    loadAdminStats(); loadAdminUsers(); loadAdminPosts();
  }
  async function loadAdminStats() {
    const count = (q) => q.then((r) => r.count ?? 0);
    const [u, p, po] = await Promise.all([
      count(sb.from('profiles').select('*', { count: 'exact', head: true })),
      count(sb.from('profiles').select('*', { count: 'exact', head: true }).eq('is_pro', true)),
      count(sb.from('posts').select('*', { count: 'exact', head: true }))
    ]);
    $('statUsers').textContent = u; $('statPro').textContent = p; $('statPosts').textContent = po;
  }
  async function loadAdminUsers() {
    const box = $('adminUsersList');
    const { data: profiles } = await sb.from('profiles').select('id,username,role,is_pro,is_banned')
      .order('created_at', { ascending: false }).limit(100);
    if (!profiles?.length) { box.innerHTML = '<p class="muted-s">Nenhum utilizador registado.</p>'; return; }
    box.innerHTML = profiles.map((p) => {
      const role = p.role === 'admin' ? 'admin' : 'user';
      const self = p.id === me();
      return `<div class="list-row" style="flex-wrap:wrap">
        <div><b>@${esc(p.username)}</b><span class="pill ${role === 'admin' ? 'admin' : ''}">${esc(role.toUpperCase())}</span>
        <span class="pill ${p.is_pro ? 'pro' : 'free'}">${p.is_pro ? 'PRO' : 'GRÁTIS'}</span>${p.is_banned ? '<span class="pill free">BANIDO</span>' : ''}</div>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <button class="btn-sm ${p.is_pro ? 'btn-amber' : 'btn-green'}" data-act="admin-toggle-pro" data-id="${esc(p.id)}" data-pro="${p.is_pro ? 1 : 0}">${p.is_pro ? 'Remover PRO' : 'Tornar PRO'}</button>
          ${self ? '' : `<button class="btn-sm btn-blue" data-act="admin-toggle-role" data-id="${esc(p.id)}" data-role="${role === 'admin' ? 'user' : 'admin'}">${role === 'admin' ? 'Tornar Utilizador' : 'Tornar Admin'}</button>
          <button class="btn-sm btn-red" data-act="admin-toggle-ban" data-id="${esc(p.id)}" data-banned="${p.is_banned ? 1 : 0}">${p.is_banned ? 'Desbanir' : 'Banir'}</button>`}
        </div></div>`;
    }).join('');
  }
  async function loadAdminPosts() {
    const box = $('adminPostsList');
    const { data: posts } = await sb.from('posts').select('id,user_id,content')
      .order('created_at', { ascending: false }).limit(50);
    if (!posts?.length) { box.innerHTML = '<p class="muted-s">Nenhuma publicação para moderar.</p>'; return; }
    await hydrate(posts.map((p) => p.user_id));
    box.innerHTML = posts.map((p) => `
      <div class="list-row"><div class="grow wrap"><b class="accent">@${esc(nameOf(p.user_id))}</b>:
      <span>${esc(p.content || '[Apenas Mídia]')}</span></div>
      <button class="btn-sm btn-red" data-act="admin-delete-post" data-id="${esc(p.id)}">Apagar</button></div>`).join('');
  }
  async function adminTogglePro(id, wasPro) {
    if (!UUID_RE.test(id)) return;
    const { error } = await sb.rpc('admin_set_pro', { target: id, pro: !wasPro });
    if (error) fail('Erro:', error); else { loadAdminUsers(); loadAdminStats(); }
  }
  async function adminToggleRole(id, newRole) {
    if (!UUID_RE.test(id) || !['user', 'admin'].includes(newRole)) return;
    if (!confirm(`Deseja alterar o cargo deste utilizador para ${newRole}?`)) return;
    const { error } = await sb.rpc('admin_set_role', { target: id, new_role: newRole });
    if (error) fail('Erro:', error); else loadAdminUsers();
  }
  async function adminToggleBan(id, wasBanned) {
    if (!UUID_RE.test(id)) return;
    let reason = null;
    if (!wasBanned) {
      reason = prompt('Motivo do banimento (opcional):');
      if (reason === null) return;
    }
    const { error } = await sb.rpc('admin_ban_user', { target: id, ban: !wasBanned, reason });
    if (error) fail('Erro:', error); else loadAdminUsers();
  }
  async function adminPublishBanner() {
    const message = $('adminBannerMsg').value.trim().slice(0, 500);
    const type = ['info', 'warning', 'success'].includes($('adminBannerType').value) ? $('adminBannerType').value : 'info';
    if (!message) { toast('Escreva a mensagem do comunicado.'); return; }
    const off = await sb.from('global_announcements').update({ is_active: false }).eq('is_active', true);
    if (off.error) { fail('❌ Erro:', off.error); return; }
    const { error } = await sb.from('global_announcements').insert([{ message, type, is_active: true }]);
    if (error) { fail('❌ Erro ao publicar banner:', error); return; }
    $('adminBannerMsg').value = ''; toast('✅ Banner publicado com sucesso!'); loadGlobalBanner();
  }
  async function adminClearBanner() {
    const { error } = await sb.from('global_announcements').update({ is_active: false }).eq('is_active', true);
    if (error) fail('❌ Erro ao desativar banners:', error);
    else { toast('✅ Todos os banners foram desativados.'); loadGlobalBanner(); }
  }
  async function adminDeletePost(id) {
    if (!UUID_RE.test(id) || !confirm('Deseja apagar esta publicação?')) return;
    const { error } = await sb.rpc('admin_delete_content', { kind: 'post', item: id });
    if (error) { fail('Erro:', error); return; }
    $('post-' + id)?.remove(); loadAdminPosts(); loadAdminStats();
  }

  // ============================================================
  // REALTIME PERSISTENTE (eventos respeitam as policies de SELECT)
  // ============================================================
  function setupRealtime() {
    const uid = me();
    setChan('feed', sb.channel('feed')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'posts' }, (p) => onNewPost(p.new))
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'posts' }, (p) => { if (UUID_RE.test(p.old?.id || '')) $('post-' + p.old.id)?.remove(); })
      .subscribe());
    setChan('tasks', sb.channel('tasks-' + uid)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tasks', filter: `user_id=eq.${uid}` }, refreshTasks)
      .subscribe());
    const onReq = () => { if (isVisible('messagesView')) refreshDmSidebar(); };
    setChan('requests', sb.channel('requests-' + uid)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'contact_requests', filter: `receiver_id=eq.${uid}` }, onReq)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'contact_requests', filter: `sender_id=eq.${uid}` }, onReq)
      .subscribe());
    setChan('notifs', sb.channel('notifs-' + uid)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notifications', filter: `user_id=eq.${uid}` }, () => {
        toast('🔔 Nova notificação'); if (isVisible('notificationsView')) loadNotifications();
      }).subscribe());
    setChan('banner', sb.channel('banner')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'global_announcements' }, loadGlobalBanner)
      .subscribe());
  }

  // ============================================================
  // AÇÕES (delegação de eventos: nada de onclick inline)
  // ============================================================
  const actions = {
    'open-profile': (el) => openProfile(el.dataset.id),
    'follow-toggle': (el) => toggleFollow(el.dataset.id),
    'edit-profile': () => openEditProfile(),
    'save-profile': () => saveProfile(),
    'remove-avatar': () => clearAvatarChoice(),
    'show-followers': () => showFollowList('followers'),
    'show-following': () => showFollowList('following'),
    'scroll-posts': () => $('profilePostsGrid').scrollIntoView({ behavior: 'smooth', block: 'start' }),
    'view-my-post': (el) => openMyPost(el.dataset.id),
    'delete-my-post': (el) => deleteMyPost(el.dataset.id),
    'toggle-comments': (el) => toggleComments(el.dataset.post),
    'submit-comment': (el) => submitComment(el.dataset.post),
    'delete-comment': (el) => deleteComment(el.dataset.id, el.dataset.post),
    'share': (el) => openShare(el.dataset.post),
    'share-group': (el) => sendPostToGroup(el.dataset.group, el.dataset.post, el.dataset.gname),
    'copy-link': (el) => copyPostLink(el.dataset.post),
    'send-contact': (el) => sendContactRequest(el.dataset.id, el.dataset.name, el.dataset.resend),
    'respond-request': (el) => respondRequest(el.dataset.id, el.dataset.status, !!el.dataset.close),
    'block-user': (el) => toggleBlock(el.dataset.id, el.dataset.blocked === '1'),
    'open-dm': (el) => openDm(el.dataset.id, el.dataset.name),
    'open-dm-modal': (el) => { closeModal(); navigate('messagesView'); openDm(el.dataset.id, el.dataset.name); },
    'toggle-task': (el) => toggleTask(el.dataset.id, el.dataset.done === '1'),
    'delete-task': (el) => deleteTask(el.dataset.id),
    'delete-content': (el) => deleteContent(el.dataset.id),
    'open-subject': (el) => openSubject(el.dataset.id),
    'enter-group': (el) => enterGroup(el.dataset.id),
    'invite-member': () => openInviteMember(),
    'add-member': (el) => addMember(el.dataset.id),
    'back-groups': () => loadGroups(),
    'close-banner': () => { $('systemGlobalBanner').innerHTML = ''; },
    'load-more': () => loadPosts(false),
    'save-quick-note': () => saveQuickNote(),
    'admin-toggle-pro': (el) => adminTogglePro(el.dataset.id, el.dataset.pro === '1'),
    'admin-toggle-role': (el) => adminToggleRole(el.dataset.id, el.dataset.role),
    'admin-toggle-ban': (el) => adminToggleBan(el.dataset.id, el.dataset.banned === '1'),
    'admin-publish-banner': () => adminPublishBanner(),
    'admin-clear-banner': () => adminClearBanner(),
    'admin-delete-post': (el) => adminDeletePost(el.dataset.id)
  };
  function setupDelegation() {
    document.addEventListener('click', (e) => {
      const el = e.target.closest('[data-act]');
      if (!el) return;
      const fn = Object.prototype.hasOwnProperty.call(actions, el.dataset.act) ? actions[el.dataset.act] : null;
      if (fn) fn(el, e);
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target.classList?.contains('comment-input')) {
        e.preventDefault(); submitComment(e.target.dataset.post);
      }
      if (e.key === 'Enter' && e.target.classList?.contains('ig-tile')) {
        e.preventDefault(); openMyPost(e.target.dataset.id);
      }
    });
    document.addEventListener('input', (e) => {
      if (e.target.id === 'groupSearchInput') {
        const q = e.target.value.toLowerCase();
        document.querySelectorAll('.share-item').forEach((i) => { i.style.display = i.dataset.name.includes(q) ? 'flex' : 'none'; });
      }
    });
  }
  function bindControls() {
    $('postFileInput').addEventListener('change', async (e) => {
      const file = e.target.files[0]; if (!file) return;
      try {
        toast('A carregar mídia para o post...');
        state.postFileUrl = await uploadFile(file, 'posts', IMG_TYPES);
        toast('Mídia pronta para publicar!');
      } catch (err) { toast('Erro ao enviar ficheiro: ' + uploadErr(err)); state.postFileUrl = null; e.target.value = ''; }
    });
    $('createPostBtn').addEventListener('click', createPost);
    $('newSubjectBtn').addEventListener('click', createSubject);
    $('addSubject2').addEventListener('click', createSubject);
    $('createGroupBtn').addEventListener('click', createGroup);
    $('globalNewTaskBtn').addEventListener('click', () => createTask(null));
    $('newTaskBtn').addEventListener('click', () => createTask(state.subjectId));
    $('newTaskBtn2').addEventListener('click', () => createTask(state.subjectId));
    $('saveNoteBtn').addEventListener('click', saveNotes);
    $('deleteSubjectBtn').addEventListener('click', deleteSubject);
    $('newLinkBtn').addEventListener('click', addLink);
    $('fileInput').addEventListener('change', (e) => { uploadSubjectFile(e.target.files[0]); e.target.value = ''; });
    $('quickNoteBtn').addEventListener('click', openQuickNote);
    $('groupFileInput').addEventListener('change', handleGroupFile);
    $('chatSendBtn').addEventListener('click', sendGroupMessage);
    $('chatInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); sendGroupMessage(); } });
    $('dmSendBtn').addEventListener('click', sendDm);
    $('dmInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); sendDm(); } });
    $('userSearchInput').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(searchUsers, 300); });
    // O is_pro só é ativado por webhook verificado do gateway de pagamento (Edge Function), nunca pelo cliente.
    $('subscribeProBtn').addEventListener('click', () =>
      toast(state.profile?.is_pro ? 'Você já é PRO. Obrigado! ⭐' : 'Os pagamentos do plano PRO chegam em breve.'));
  }
  function initApp() {
    if (state.initialized) return;
    state.initialized = true;
    bindControls();
    loadGlobalBanner();
    loadFollowing().then(() => { loadPosts(true).then(gotoPostFromHash); });
    loadSubjects(); loadTasks();
    setupRealtime();
  }

  // ---------- Arranque ----------
  document.addEventListener('DOMContentLoaded', () => {
    setupTheme(); setupAuth(); setupNavigation(); setupDelegation();
    if (!sb) { showAuth(); $('authMsg').textContent = bootError || 'Erro ao carregar o Supabase. Verifique config.js e a conexão.'; return; }
    sb.auth.onAuthStateChange((evt) => { if (evt === 'SIGNED_OUT' && state.user) location.reload(); });
    checkUser();
  });
})();

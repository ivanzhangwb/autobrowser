const $ = selector => document.querySelector(selector);
$('header').innerHTML = `
  <div class="brand">
    <svg width="40" height="32" viewBox="0 0 40 32" fill="none" aria-hidden="true">
      <circle cx="26" cy="8" r="6" fill="#f07849"/>
      <path d="M2 25L14 6L24 22L30 14L38 25M4 29H36" stroke="currentColor" stroke-width="3.4" stroke-linejoin="round"/>
    </svg>
    远山邮局 <small>RIDGE POST</small>
  </div>
  <aside><i></i> 本地演示 · 不会寄出</aside>`;

$('article').innerHTML = `
  <div class="picture">
    <img id="view" alt="">
    <div class="stamp" aria-hidden="true">
      <svg viewBox="0 0 100 100" fill="none" stroke="currentColor">
        <circle cx="50" cy="50" r="46" stroke-width="2"/><circle cx="50" cy="50" r="41"/>
        <path d="M20 37H80M20 63H80M34 30L42 19L51 29L58 22L66 30M37 74H63" stroke-width="2"/>
        <text x="50" y="55" fill="currentColor" text-anchor="middle" stroke="none">AIR MAIL</text>
      </svg>
    </div>
  </div>
  <div class="paper">
    <div class="letter"><div>致 <b id="to"></b></div><p id="note"></p></div>
    <div class="mark" aria-hidden="true">
      <svg viewBox="0 0 100 55" fill="none" stroke="currentColor" stroke-width="2.2">
        <path d="M4 14C36 -3 64 32 96 14M4 28C36 11 64 46 96 28M4 42C36 25 64 60 96 42"/>
      </svg>
      <small>PAR AVION</small>
    </div>
  </div>`;

// Only the local, disposable tab needs draft state across full document loads.
const draft = {
  recipient: sessionStorage.getItem('recipient') ?? '',
  message: sessionStorage.getItem('message') ?? '',
  scene: sessionStorage.getItem('scene') === 'coast' ? 'coast' : 'alpine'
};
function render() {
  document.body.dataset.scene = draft.scene;
  $('#to').textContent = draft.recipient || '______';
  $('#note').textContent = draft.message || '愿每一段旅程，都有回音。';
  $('#view').src = '/' + draft.scene + '.svg';
  $('#view').alt = draft.scene === 'coast' ? '落日下的海湾与灯塔' : '晨曦里的雪山和松林';
  for (const choice of document.querySelectorAll('.scenes button')) {
    choice.setAttribute('aria-pressed', String(choice.id === draft.scene));
  }
}
function edit(field, value) {
  draft[field] = value;
  sessionStorage.setItem(field, value);
  sessionStorage.setItem('saved', '0');
  render();
}
render();
if ($('#next')) {
  for (const name of ['recipient', 'message']) {
    const input = document.getElementById(name);
    input.value = draft[name];
    input.addEventListener('input', () => edit(name, input.value));
  }
  for (const choice of document.querySelectorAll('.scenes button')) {
    choice.onclick = () => edit('scene', choice.id);
  }
  $('#next').onclick = () => location.assign('/result.html');
} else {
  const save = $('#save');
  function showSaved() {
    $('#count').textContent = '1';
    save.disabled = true;
    save.textContent = '已收藏 ✓';
    $('h1').textContent = '明信片已收藏';
    document.title = '已收藏 · 远山邮局';
  }
  save.onclick = () => {
    sessionStorage.setItem('saved', '1');
    showSaved();
  };
  if (sessionStorage.getItem('saved') === '1') showSaved();
}

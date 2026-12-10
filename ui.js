/* Quiz Helper — couche UI du side panel (orb, sélecteur, humanizer, panneaux).
   La logique du quiz reste dans popup.js, qui pilote l'UI via window.UI. */
(() => {
  const $ = id => document.getElementById(id);
  const app = $('app');
  const DMAX = 180;
  const PH = ['Médias', 'Analyse IA', 'Cochage', 'Suivant'];

  /* ---------------- réglages (persistés) ---------------- */
  const DEF = { key: '', model: 'gemini-3.5-flash-lite', wait: true, maxQ: 60, human: false, errRate: 10, dMin: 30, dMax: 60, mode: 'auto' };
  const S = { ...DEF };
  const store = {
    get: cb => (window.chrome?.storage?.local
      ? chrome.storage.local.get(Object.keys(DEF), cb)
      : cb(JSON.parse(localStorage.getItem('qh') || '{}'))),
    set: o => (window.chrome?.storage?.local ? chrome.storage.local.set(o) : localStorage.setItem('qh', JSON.stringify({ ...S, ...o }))),
  };
  const save = () => { const { ...o } = S; store.set(o); };

  /* ---------------- état d'exécution ---------------- */
  const R = { status: 'idle', q: 0, total: null, phase: -1, waitS: 0, checked: 0, answers: 0, errors: 0, sec: 0, msg: '', progress: 0 };
  let clock = null;
  const busy = () => R.status === 'running' || R.status === 'busy';

  /* ---------------- orb : anneau de LEDs ---------------- */
  const LEDS = 24, ring = $('ring');
  for (let i = 0; i < LEDS; i++) {
    const a = i / LEDS * Math.PI * 2, e = document.createElement('i');
    e.className = 'led';
    e.style.transform = `translate(calc(var(--os) * ${(Math.sin(a) * .455).toFixed(4)}), calc(var(--os) * ${(-Math.cos(a) * .455).toFixed(4)}))`;
    ring.appendChild(e);
  }
  // taille de l'orb selon la place disponible (largeur et hauteur du panneau)
  const stk = $('stk'), orbEl = $('orb');
  const fit = () => {
    const w = app.clientWidth - 70, h = stk.clientHeight - 150;
    orbEl.style.setProperty('--os', Math.round(Math.max(140, Math.min(272, w, h))) + 'px');
  };
  new ResizeObserver(fit).observe(app);

  /* ---------------- orb : shader verre + liquide ---------------- */
  const FS = `precision mediump float;uniform vec2 R;uniform float T,P,RUN,ERR,DARK,HUM;
void main(){
  vec2 uv=(gl_FragCoord.xy*2.-R)/R.y;float r=length(uv);
  if(r>1.){gl_FragColor=vec4(0.);return;}
  float z=sqrt(1.-r*r);vec3 n=vec3(uv,z);
  vec2 ru=uv*(.78+.22*z);
  float lvl=-.92+1.84*P;
  float wv=sin(ru.x*6.+T*2.)*.035*(.3+RUN)+sin(ru.x*11.-T*3.1)*.018*(.2+RUN);
  float liq=smoothstep(.01,-.01,ru.y-(lvl+wv));
  float t=T*.35;float pl=sin(ru.x*3.+t)+sin(ru.y*4.-t*1.3)+sin((ru.x+ru.y)*3.+t*.7);
  vec3 c1=vec3(.36,.55,1.),c2=vec3(.69,.42,1.),c3=vec3(1.,.42,.71);
  vec3 lc=mix(mix(c1,c3,.5+.5*sin(pl+ru.y*2.)),c2,.35);
  vec3 bgIn=DARK>.5?vec3(.035,.035,.05):vec3(.82,.83,.88);
  vec3 col=mix(bgIn,lc*(.75+.35*(1.-ru.y*.5)),liq);
  col+=lc*smoothstep(.05,0.,abs(ru.y-(lvl+wv)))*.9;
  for(int i=0;i<10;i++){
    float fi=float(i);if(fi>=HUM*ERR*30.+.5)break;
    float bx=fract(fi*.371+.13)*1.3-.65;float sp=.12+fract(fi*.53)*.15;
    float by=-.95+mod(T*sp*(.4+RUN)+fi*.37,max(lvl+.95,.05));
    float bd=length(ru-vec2(bx+.03*sin(T*2.+fi),by));float br=.025+.02*fract(fi*.77);
    col+=vec3(1.)*smoothstep(.012,0.,abs(bd-br))*.7*liq;
  }
  float fr=pow(1.-z,2.6);
  col=mix(col,DARK>.5?vec3(.75,.8,1.):vec3(1.),fr*.55);
  vec3 Ld=normalize(vec3(-.5,.6,.8));vec3 h=normalize(Ld+vec3(0.,0.,1.));
  col+=pow(max(dot(n,h),0.),70.)*1.3;
  col+=smoothstep(.28,.0,length((uv-vec2(-.36,.44))*vec2(1.,1.6)))*.3;
  col+=smoothstep(.9,1.,r)*.12;
  float al=smoothstep(1.,.985,r);
  gl_FragColor=vec4(col*al,al);
}`;
  const canvas = $('orbGl'), gl = canvas.getContext('webgl', { premultipliedAlpha: true, alpha: true, antialias: false });
  const dark = matchMedia('(prefers-color-scheme: dark)');
  let U = null;
  if (gl) {
    const prog = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, 'attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}'], [gl.FRAGMENT_SHADER, FS]]) {
      const sh = gl.createShader(type); gl.shaderSource(sh, src); gl.compileShader(sh); gl.attachShader(prog, sh);
    }
    gl.linkProgram(prog); gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    U = {}; for (const k of ['R', 'T', 'P', 'RUN', 'ERR', 'DARK', 'HUM']) U[k] = gl.getUniformLocation(prog, k);
  }
  let smoothP = 0;
  const frame = ms => {
    smoothP += (R.progress - smoothP) * .06;
    if (U && !document.hidden) {
      const dpr = Math.min(2, devicePixelRatio || 1), w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
      if (w && h) {
        if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
        gl.viewport(0, 0, w, h);
        gl.uniform2f(U.R, w, h); gl.uniform1f(U.T, ms / 1000); gl.uniform1f(U.P, smoothP);
        gl.uniform1f(U.RUN, R.status === 'running' ? 1 : 0); gl.uniform1f(U.ERR, S.errRate / 100);
        gl.uniform1f(U.DARK, dark.matches ? 1 : 0); gl.uniform1f(U.HUM, S.human ? 1 : 0);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);

  /* ---------------- rendu ---------------- */
  const fmtS = v => v >= 60 ? `${Math.floor(v / 60)} min${v % 60 ? ' ' + String(v % 60).padStart(2, '0') : ''}` : `${v} s`;
  const pausing = () => R.status === 'running' && R.waitS > 0;
  const mmss = s => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  const txt = (id, v) => { const e = $(id); if (e.textContent !== String(v)) e.textContent = v; };

  function render() {
    const run = R.status === 'running', isBusy = busy();
    app.classList.toggle('is-run', run);
    app.classList.toggle('is-busy', isBusy);
    app.classList.toggle('is-err', R.status === 'error');
    app.classList.toggle('human-on', S.human);
    app.classList.toggle('mode-man', S.mode === 'manuel');
    app.style.setProperty('--pct', R.progress);

    // orb
    txt('qNum', R.q); txt('qSub', R.total ? `SUR ${R.total}` : R.q ? 'ÉTAPE' : 'QUESTION');
    const lit = R.progress * LEDS;
    [...ring.children].forEach((e, i) => { e.classList.toggle('on', i < Math.floor(lit) || (run && i === Math.floor(lit))); e.classList.toggle('blink', run && i === Math.floor(lit)); });

    // pastille
    const pill = pausing() ? `Pause ${R.waitS} s`
      : run ? (R.q ? `${R.total ? 'Question' : 'Étape'} ${R.q} · ${PH[Math.max(0, R.phase)]}` : 'Démarrage')
      : R.status === 'busy' ? 'Analyse…'
      : R.status === 'done' ? (R.msg || 'Terminé')
      : R.status === 'error' ? (R.msg || 'Erreur')
      : (R.msg || 'Prêt');
    txt('pillTxt', pill);
    $('pillLed').classList.toggle('on', run || R.status === 'busy' || R.status === 'error');
    $('pillLed').classList.toggle('blink', pausing() || R.status === 'busy' || R.status === 'error');

    // gros bouton
    txt('goLbl', run ? 'Stop' : R.status === 'busy' ? 'Analyse…' : S.mode === 'manuel' ? 'Analyser' : 'Lancer');
    $('go').disabled = R.status === 'busy';
    $('go').title = run ? 'Arrêter la boucle' : S.mode === 'manuel' ? 'Analyser et surligner, sans cocher' : 'Vidéos, réponses et Suivant, en boucle';
    $('icPlay').style.display = run ? 'none' : ''; $('icStop').style.display = run ? '' : 'none';

    // sélecteur
    $('ledMan').classList.toggle('on', S.mode === 'manuel'); $('ledAuto').classList.toggle('on', S.mode === 'auto');
    $('mode').setAttribute('aria-checked', S.mode === 'auto');
    $('mode').setAttribute('aria-label', `Mode : ${S.mode === 'auto' ? 'Auto' : 'Manuel'} (cliquer pour changer)`);

    // humanizer
    $('human').setAttribute('aria-checked', S.human); txt('humanSt', S.human ? 'ON' : 'OFF');
    $('errKnob').style.setProperty('--v', S.errRate / 100);
    $('errKnob').setAttribute('aria-valuenow', S.errRate); $('errKnob').setAttribute('aria-valuetext', S.errRate + ' %');
    txt('errVal', S.errRate + ' %');
    const rail = $('rail'); rail.style.setProperty('--a', S.dMin / DMAX); rail.style.setProperty('--b', S.dMax / DMAX);
    $('rcMin').setAttribute('aria-valuenow', S.dMin); $('rcMax').setAttribute('aria-valuenow', S.dMax);
    txt('delayVal', S.dMax > 0 ? `${fmtS(S.dMin)} – ${fmtS(S.dMax)}` : 'Aucune');
    document.querySelectorAll('#presets .pk').forEach(b => {
      const on = +b.dataset.min === S.dMin && +b.dataset.max === S.dMax;
      b.setAttribute('aria-pressed', on); b.querySelector('.led').classList.toggle('on', on);
    });

    // verrouillage pendant l'exécution : tout sauf Stop et Détails
    document.querySelectorAll('.lockable button, button.lockable, #sheetSet input, #sheetSet button.tog').forEach(b => { b.disabled = isBusy; });
    ['errKnob', 'rcMin', 'rcMax'].forEach(id => { $(id).tabIndex = isBusy ? -1 : 0; $(id).setAttribute('aria-disabled', isBusy); });

    // détails
    txt('sumChecked', R.answers ? `${R.checked}/${R.answers}` : R.checked);
    txt('sumErr', R.errors); txt('sumTime', mmss(R.sec));

    // réglages
    $('wait').setAttribute('aria-checked', S.wait);
  }

  /* ---------------- interactions ---------------- */
  const set = (k, v) => {
    if (busy()) return;
    if (k === 'errRate') v = Math.round(Math.min(100, Math.max(0, v)) / 5) * 5;
    if (k === 'dMin' || k === 'dMax') {
      v = Math.round(Math.min(DMAX, Math.max(0, v)) / 5) * 5;
      if (k === 'dMin' && S.dMax < v) S.dMax = v;
      if (k === 'dMax' && S.dMin > v) S.dMin = v;
    }
    S[k] = v; save(); render();
  };

  $('mode').onclick = () => { if (!busy()) { S.mode = S.mode === 'auto' ? 'manuel' : 'auto'; R.msg = ''; save(); render(); } };
  $('human').onclick = () => { if (!busy()) { S.human = !S.human; save(); render(); } };
  $('wait').onclick = () => { if (!busy()) { S.wait = !S.wait; save(); render(); } };
  $('presets').onclick = e => { const b = e.target.closest('.pk'); if (!b || busy()) return; S.dMin = +b.dataset.min; S.dMax = +b.dataset.max; save(); render(); };

  // knob : glisser (haut/bas), molette, flèches
  const knob = $('errKnob');
  let kd = null;
  knob.addEventListener('pointerdown', e => { if (busy()) return; e.preventDefault(); knob.focus(); knob.setPointerCapture(e.pointerId); kd = { y: e.clientY, x: e.clientX, v: S.errRate }; });
  knob.addEventListener('pointermove', e => { if (kd) set('errRate', kd.v + ((kd.y - e.clientY) + (e.clientX - kd.x) * .5) / 170 * 100); });
  knob.addEventListener('pointerup', () => kd = null);
  knob.addEventListener('wheel', e => { if (busy()) return; e.preventDefault(); set('errRate', S.errRate + (e.deltaY < 0 ? 5 : -5)); }, { passive: false });
  const keyStep = (k, step) => e => {
    if (busy()) return;
    const d = { ArrowUp: step, ArrowRight: step, ArrowDown: -step, ArrowLeft: -step, PageUp: step * 4, PageDown: -step * 4 }[e.key];
    if (e.key === 'Home') { e.preventDefault(); return set(k, 0); }
    if (e.key === 'End') { e.preventDefault(); return set(k, k === 'errRate' ? 100 : DMAX); }
    if (d) { e.preventDefault(); set(k, S[k] + d); }
  };
  knob.addEventListener('keydown', keyStep('errRate', 5));

  // fader double
  const rail = $('rail');
  let rd = null;
  const railVal = x => { const r = rail.getBoundingClientRect(); return (x - r.left - 11) / (r.width - 22) * DMAX; };
  rail.addEventListener('pointerdown', e => {
    if (busy()) return;
    e.preventDefault(); rail.setPointerCapture(e.pointerId);
    let k = e.target.id === 'rcMin' ? 'dMin' : e.target.id === 'rcMax' ? 'dMax' : null;
    if (!k) { const v = railVal(e.clientX); k = S.dMin === S.dMax ? (v < S.dMin ? 'dMin' : 'dMax') : (Math.abs(v - S.dMin) <= Math.abs(v - S.dMax) ? 'dMin' : 'dMax'); set(k, v); }
    $(k === 'dMin' ? 'rcMin' : 'rcMax').focus(); rd = k;
  });
  rail.addEventListener('pointermove', e => { if (rd) set(rd, railVal(e.clientX)); });
  rail.addEventListener('pointerup', () => rd = null);
  $('rcMin').addEventListener('keydown', keyStep('dMin', 5));
  $('rcMax').addEventListener('keydown', keyStep('dMax', 5));

  // panneaux
  const sheet = which => { app.classList.toggle('show-det', which === 'det'); app.classList.toggle('show-set', which === 'set'); };
  $('openDetails').onclick = () => sheet(app.classList.contains('show-det') ? null : 'det');
  $('openSettings').onclick = () => sheet(app.classList.contains('show-set') ? null : 'set');
  $('scrim').onclick = () => sheet(null);
  document.querySelectorAll('[data-close]').forEach(b => b.onclick = () => sheet(null));
  addEventListener('keydown', e => { if (e.key === 'Escape') sheet(null); });

  // champs des réglages
  const bindInput = (id, k, num) => $(id).addEventListener('change', () => {
    let v = $(id).value.trim();
    if (num) { v = Math.max(+$(id).min, Math.min(+$(id).max, Math.round(+v) || DEF[k])); $(id).value = v; }
    S[k] = v; save(); render();
  });
  bindInput('key', 'key'); bindInput('model', 'model'); bindInput('maxq', 'maxQ', true);

  // gros bouton : délègue à popup.js
  const H = {};
  $('go').onclick = () => {
    if (R.status === 'running') return H.stop?.();
    if (R.status === 'busy') return;
    if (!S.key) { R.status = 'error'; R.msg = 'Clé API manquante'; render(); sheet('set'); setTimeout(() => $('key').focus(), 350); return; }
    (S.mode === 'manuel' ? H.manual : H.auto)?.();
  };

  /* ---------------- API pour popup.js ---------------- */
  window.UI = {
    settings: () => ({ ...S }),
    on: h => Object.assign(H, h),
    update(patch) {
      const wasRun = R.status === 'running';
      Object.assign(R, patch);
      if (R.status === 'running' && !wasRun) { R.sec = 0; clearInterval(clock); clock = setInterval(() => { R.sec++; render(); }, 1000); }
      if (R.status !== 'running' && wasRun) clearInterval(clock);
      render();
    },
    openDetails: () => sheet('det'),
  };

  store.get(saved => {
    Object.assign(S, Object.fromEntries(Object.entries(saved || {}).filter(([, v]) => v !== undefined)));
    $('key').value = S.key; $('model').value = S.model; $('maxq').value = S.maxQ;
    render(); fit();
  });
  render(); fit();
})();

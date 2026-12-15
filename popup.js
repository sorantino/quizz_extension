const $ = id => document.getElementById(id);

let running = false;
const log = (msg, append = false) => {
  $('out').textContent = append ? ($('out').textContent + '\n' + msg) : msg;
  $('out').scrollTop = $('out').scrollHeight;
};
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- 1. Lire la page (texte + transcript + sous-titres + images) ----------
async function scrapePage(tabId) {
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId },
    func: async () => {
      document.querySelectorAll('[data-qh-img]').forEach(e => delete e.dataset.qhImg);
      const allImgs = [...document.images].filter(i => i.naturalWidth >= 40 && i.naturalHeight >= 40);
      // Priorise les images visibles pour ne pas saturer le plafond de 20 avec des images masquées
      const imgs = [...allImgs.filter(i => i.checkVisibility?.()), ...allImgs.filter(i => !i.checkVisibility?.())].slice(0, 20);
      const marks = imgs.map((img, i) => {
        img.dataset.qhImg = i;
        const s = document.createElement('span');
        s.textContent = ` [IMAGE ${i}] `;
        img.before(s);
        return s;
      });
      const extras = [];
      const seen = new Set();
      for (const el of document.body.querySelectorAll('*:not(script):not(style):not(noscript):not(template)')) {
        if (el.checkVisibility() || !el.parentElement?.checkVisibility()) continue;
        const t = el.textContent.replace(/\s+/g, ' ').trim();
        if (t.length > 20 && !seen.has(t)) { seen.add(t); extras.push('[Contenu masqué : autre onglet / transcription]\n' + t); }
      }
      for (const tr of document.querySelectorAll('track[src]')) {
        try {
          const vtt = await (await fetch(tr.src)).text();
          extras.push('[Sous-titres audio/vidéo]\n' + vtt.replace(/^WEBVTT.*$|^\d+$|^.*-->.*$/gm, '').replace(/\n{2,}/g, '\n').trim());
        } catch {}
      }
      // Garde le texte visible (et la pop-in transcript en fin de DOM) prioritaire avant le contenu masqué
      const visibleText = (document.body.innerText || '').slice(0, 22000);
      const hiddenText = extras.join('\n\n').slice(0, Math.max(0, 30000 - visibleText.length - 2));
      const text = (hiddenText ? visibleText + '\n\n' + hiddenText : visibleText).slice(0, 30000);
      marks.forEach(s => s.remove());
      return { text, imgSrcs: imgs.map(i => i.currentSrc || i.src) };
    },
  });
  return result;
}

// ---------- 1bis. Révéler le transcript ("Voir le transcript") avant l'analyse ----------
async function revealTranscript(tabId) {
  try {
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        // Déjà ouvert en pop-in (GlobalExam)
        if (document.querySelector('[data-testid="close-modal"]')?.checkVisibility?.()) return 0;
        const showRe = /(voir|afficher|show|lire|open).{0,20}(transcript|transcription|texte)|^transcript/i;
        const hideRe = /(masquer|cacher|hide|fermer|close)/i;
        // 1) Bouton dédié (global-exam) : UN seul clic, et seulement s'il est fermé
        const toggle = document.querySelector('[data-testid="transcript-toggle"]');
        if (toggle && toggle.checkVisibility?.()) {
          if (hideRe.test((toggle.innerText || '').trim())) return 0; // déjà ouvert
          try { toggle.click(); return 1; } catch { return 0; }
        }
        // 2) Fallback texte : premier candidat seulement (jamais le <span> interne après coup)
        for (const b of document.querySelectorAll('button, a, [role=button]')) {
          const t = (b.innerText || b.textContent || '').trim();
          if (t.length < 60 && showRe.test(t) && !hideRe.test(t) && b.checkVisibility?.()) {
            try { b.click(); return 1; } catch {}
          }
        }
        return 0;
      },
    });
    if (result) {
      // Attendre que le transcript soit RÉELLEMENT chargé : on patiente tant que le texte grandit
      let last = 0, stable = 0;
      for (let i = 0; i < 12; i++) {
        await sleep(400);
        let len = 0;
        try {
          const [{ result: l }] = await chrome.scripting.executeScript({ target: { tabId }, func: () => (document.body.innerText || '').length });
          len = l || 0;
        } catch {}
        if (len > last) { last = len; stable = 0; } else if (++stable >= 2) break;
      }
    }
    return result;
  } catch { return 0; }
}

// ---------- 1ter. Révéler tous les onglets de texte (Texte 1 / Texte 2…) pour les charger dans le DOM ----------
async function revealTabs(tabId) {
  try {
    const [{ result: n }] = await chrome.scripting.executeScript({ target: { tabId }, func: () => {
      let tabs = [...document.querySelectorAll('[role="tab"]')].filter(t => t.checkVisibility?.());
      if (!tabs.length) {
        const re = /^(texte|text|passage|document|doc|onglet)\s*\d+$/i;
        tabs = [...document.querySelectorAll('button, a, [role=button]')]
          .filter(b => re.test((b.innerText || b.textContent || '').trim()) && b.checkVisibility?.());
      }
      return tabs.length;
    }});
    if (!n || n < 2) return n || 0; // 0 ou 1 onglet : rien à faire
    // Clique chaque onglet (force le rendu), puis revient au premier
    for (let i = 0; i <= n; i++) {
      await chrome.scripting.executeScript({ target: { tabId }, args: [i % n], func: idx => {
        let tabs = [...document.querySelectorAll('[role="tab"]')].filter(t => t.checkVisibility?.());
        if (!tabs.length) {
          const re = /^(texte|text|passage|document|doc|onglet)\s*\d+$/i;
          tabs = [...document.querySelectorAll('button, a, [role=button]')]
            .filter(b => re.test((b.innerText || b.textContent || '').trim()) && b.checkVisibility?.());
        }
        tabs[idx]?.click();
      }});
      await sleep(350);
    }
    return n;
  } catch { return 0; }
}

// ---------- 1quater. Fermer une modale (ex: pop-up transcript) avant de cocher/soumettre ----------
async function closeOverlays(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        // 1) Boutons de fermeture de pop-in dédiés (GlobalExam n'a pas de role="dialog" sur la pop-in transcript ; jamais close-button-desktop)
        for (const btn of document.querySelectorAll('[data-testid="close-modal"], [aria-label*="pop-in" i]')) {
          if (btn.checkVisibility?.()) { try { btn.click(); } catch {} }
        }
        // 2) Boutons de fermeture situés DANS une modale standard
        const dialogs = [...document.querySelectorAll('[role="dialog"],[aria-modal="true"],.modal')].filter(d => d.checkVisibility?.());
        for (const d of dialogs) {
          const btn = [...d.querySelectorAll('button,[role=button]')].find(b => {
            const al = (b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('data-testid') || '') + ' ' + (b.className || '');
            return /fermer|close|pop-in/i.test(al);
          });
          if (btn) { try { btn.click(); } catch {} }
        }
        // 3) Fallback : touche Échap (ferme la plupart des pop-ups)
        document.activeElement?.blur?.();
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true }));
      },
    });
    await sleep(400);
  } catch {}
}

// ---------- 1quinquies. Écoute/photo : convertir les réponses (phrase OU lettre) en LETTRE à cocher ----------
// Utilise le transcript (format "1." puis "A. phrase", "B. phrase"...) pour mapper phrase -> lettre.
async function resolveLetterAnswers(tabId, answers) {
  try {
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId },
      args: [answers],
      func: (answers) => {
        const norm = s => (s || '').toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
        // Groupes de radios dont le label n'est QU'une lettre A/B/C/D ?
        const groups = {};
        for (const inp of document.querySelectorAll('input[type=radio]')) {
          const lab = (inp.id && document.querySelector(`label[for="${CSS.escape(inp.id)}"]`)) || inp.closest('label');
          const t = norm(lab ? lab.textContent : '');
          if (/^[a-d]$/.test(t)) (groups[inp.name || '_'] = groups[inp.name || '_'] || []).push(t);
        }
        const names = Object.keys(groups);
        const letterOnly = names.length > 0 && names.every(n => groups[n].length >= 2);
        if (!letterOnly) return null; // pas ce type : ne rien changer

        // Parse le transcript : gère "1." seul, "1. A. phrase" (Part 1), "1. Énoncé ?" + "A. phrase" (Part 2), et (A) / A) / A.
        const lines = (document.body.innerText || '').split('\n').map(l => l.trim()).filter(Boolean);
        const optRe = /^[\(\[]?([A-Da-d])[\)\].:]\s+(.+)$/;
        const qs = []; let cur = null;
        const flush = () => { if (cur && Object.keys(cur).length >= 2) qs.push(cur); cur = null; };
        for (const l of lines) {
          const qm = l.match(/^(?:question\s*)?(\d+)\s*[.):](?:\s+(.*))?$/i);
          if (qm) {
            flush();
            cur = {};
            const rest = (qm[2] || '').trim();
            const om = rest.match(optRe);
            if (om) cur[om[1].toUpperCase()] = norm(om[2]);
            continue;
          }
          const m = l.match(optRe);
          if (m) {
            const key = m[1].toUpperCase();
            if (!cur || cur[key]) { flush(); cur = {}; }
            cur[key] = norm(m[2]);
          }
        }
        flush();
        const findIn = (q, a) => {
          if (!q) return null;
          for (const L of ['A', 'B', 'C', 'D']) {
            const s = q[L];
            if (s && (s === a || s.includes(a) || a.includes(s))) return L;
          }
          return null;
        };
        return answers.map((raw, idx) => {
          const a = norm(raw).replace(/^(?:question\s*)?\d+\s*[.):\-]\s*/i, '');
          const lm = a.match(/^[\(\[]?([a-d])[\)\].\s]?$/); if (lm) return lm[1].toUpperCase(); // déjà une lettre
          const pref = a.match(/^[\(\[]?([a-d])[\)\].:]\s*(.+)$/);
          if (pref) {
            const byText = findIn(qs[idx], pref[2].trim());
            return byText || pref[1].toUpperCase();
          }
          return findIn(qs[idx], a) || (() => { for (const q of qs) { const r = findIn(q, a); if (r) return r; } return null; })() || raw;
        });
      },
    });
    return result || answers;
  } catch { return answers; }
}

async function askAI(tab, key, model, { text, imgSrcs }) {
  // DeepSeek : API compatible OpenAI. Seul deepseek-flash lit les images ; les autres (deepseek-v4-pro) sont en texte seul
  const deepseek = model.startsWith('deepseek');
  const textOnly = deepseek && !model.includes('flash');
  const images = [];
  for (const [i, src] of textOnly ? [] : imgSrcs.entries()) {
    try {
      const b = await (await fetch(src, { credentials: 'include' })).blob();
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(b.type)) continue;
      const data = await new Promise(res => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(b); });
      images.push({ type: 'text', text: `IMAGE ${i} :` }, { type: 'image_url', image_url: { url: data } });
    } catch {}
  }
  // Screenshot résilient : la page peut ne pas être prête juste après une navigation
  let shot = null;
  for (let i = 0; i < 3 && !textOnly; i++) {
    try { shot = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 70 }); break; }
    catch { await sleep(500); }
  }

  const url = model.startsWith('gemini')
    ? 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions'
    : deepseek
      ? 'https://api.deepseek.com/chat/completions'
      : 'https://api.openai.com/v1/chat/completions';
  const userContent = textOnly
    ? 'Texte de la page (aucune capture ni image disponible, base-toi uniquement sur ce texte) :\n' + text
    : [{ type: 'text', text: 'Texte de la page :\n' + text }];
  if (shot) userContent.push({ type: 'text', text: 'Capture de la partie visible :' }, { type: 'image_url', image_url: { url: shot } });
  if (!textOnly) userContent.push(...images);
  const req = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
    body: JSON.stringify({
      model,
      messages: [
        {
          role: 'system',
          content: 'Tu reçois le texte et une capture d\'une page de QCM/quiz. Réponds uniquement par un tableau JSON contenant le texte de chaque bonne réponse, recopié exactement tel qu\'il est écrit sur la page (pas la lettre seule si le texte existe). Donne UNE réponse pour CHAQUE question visible, dans l\'ordre d\'affichage (question 1, 2, 3...), même si une case est déjà cochée ou si la question semble déjà répondue. S\'il y a 5 questions, renvoie exactement 5 réponses, une par question. Il peut y avoir PLUSIEURS questions numérotées sur la même page (ex: 19, 20, 21...) : réponds à TOUTES, y compris celles hors de la capture (sers-toi du texte fourni). Si une question autorise PLUSIEURS bonnes réponses (cases à cocher), donne toutes ses bonnes réponses. PLUSIEURS TEXTES : il peut y avoir plusieurs textes/onglets (Texte 1, Texte 2...) ; la bonne réponse peut dépendre d\'un AUTRE texte que celui affiché à l\'écran — sers-toi de TOUS les textes fournis (y compris ceux marqués comme contenu masqué/autre onglet). CAS TEXTE À TROUS : si un texte (gauche) contient des blancs numérotés comme ___(1), ___(2)... et que le panneau de droite demande UN seul blanc à la fois (identifié par son numéro entre parenthèses, ex "(2)"), réponds UNIQUEMENT pour le blanc actuellement affiché à droite, en déduisant le bon mot d\'après le texte de gauche ; renvoie alors un tableau d\'une seule réponse. CAS ÉCOUTE/PHOTO (type TOEIC Part 1/2) : si les choix de réponse sur les cartes ne sont QUE des lettres (A, B, C, D) sans texte visible, et que les phrases A-D figurent uniquement dans le transcript/l\'audio, alors renvoie la LETTRE de la bonne réponse (ex: "C") pour CHAQUE question, dans l\'ordre (une lettre par photo/question). Les images de la page sont fournies une par une avec leur numéro, et leur position est marquée [IMAGE n] dans le texte. Si une bonne réponse est une image, mets "IMAGE n". Exemple : ["Paris", "IMAGE 3"]. Rien d\'autre.',
        },
        { role: 'user', content: userContent },
      ],
    }),
  };
  let r;
  for (let i = 0; i < 4; i++) {
    r = await fetch(url, req);
    if (r.status !== 503 && r.status !== 429) break;
    if (i < 3) { log(`Serveur surchargé, nouvel essai ${i + 2}/4...`); await sleep(2000 * 2 ** i); }
  }
  const body = await r.text();
  if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + body.slice(0, 500));
  const content = JSON.parse(body)?.choices?.[0]?.message?.content;
  if (!content || typeof content !== 'string') throw new Error('Réponse vide : ' + body.slice(0, 300));
  const parseArr = txt => {
    const clean = txt.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
    try { const v = JSON.parse(clean); if (Array.isArray(v)) return v; } catch {}
    // Extrait le dernier tableau JSON valide (évite de fusionner un "[IMAGE n]" cité avant la réponse)
    for (let end = clean.lastIndexOf(']'); end !== -1; end = clean.lastIndexOf(']', end - 1)) {
      let depth = 0, inStr = false, esc = false;
      for (let i = end; i >= 0; i--) {
        const c = clean[i];
        if (esc) { esc = false; continue; }
        if (c === '\\') { esc = true; continue; }
        if (c === '"') { inStr = !inStr; continue; }
        if (inStr) continue;
        if (c === ']') depth++;
        else if (c === '[') {
          depth--;
          if (depth === 0) {
            try { const v = JSON.parse(clean.slice(i, end + 1)); if (Array.isArray(v)) return v; } catch {}
            break;
          }
        }
      }
    }
    return null;
  };
  const arr = parseArr(content);
  if (!arr) throw new Error('Réponse illisible : ' + content.slice(0, 300));
  return arr.map(String);
}

// ---------- 3. Appliquer : surligner + (optionnel) cocher la vraie case ----------
async function applyAnswers(tabId, answers, doClick, errState = { total: 0, errors: 0, target: 0 }) {
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId },
    args: [answers, doClick, errState],
    func: async (answers, doClick, errState) => {
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      document.querySelectorAll('.qh-hl').forEach(e => { e.classList.remove('qh-hl'); e.style.background = e.style.outline = ''; });
      const norm = s => (s || '').toLowerCase().replace(/\s+/g, ' ').trim();
      const els = [...document.body.querySelectorAll('*:not(script):not(style)')];
      const missed = [], hidden = [], checked = [], mistakes = [];
      // Régulateur d'erreurs « sur la leçon » : garde le ratio errors/total proche de la cible, réparti + aléatoire
      const es = { total: errState.total || 0, errors: errState.errors || 0, target: errState.target || 0 };

      // Coche en SCROLLANT d'abord la question dans la vue (sinon les radios sr-only hors écran
      // reçoivent le clic mais GlobalExam n'enregistre pas la sélection → « Pas de réponse »).
      const tick = async inp => {
        if (inp.disabled) return;
        const lab = (inp.id && document.querySelector(`label[for="${CSS.escape(inp.id)}"]`)) || inp.closest('label');
        try { (lab || inp).scrollIntoView({ block: 'center', behavior: 'instant' }); } catch {}
        await sleep(220);
        if (!inp.checked) {
          // Radios custom (input sr-only + label stylé) : cliquer le <label> visible déclenche nativement React
          if (lab && lab.checkVisibility?.()) lab.click();
          if (!inp.checked) { inp.focus?.(); inp.click(); }
          if (!inp.checked) inp.closest('label')?.click();
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          inp.dispatchEvent(new Event('change', { bubbles: true }));
        }
        await sleep(130);
      };
      // Texte du label associé à un input radio/checkbox
      const labelOf = inp => {
        if (inp.id) { const l = document.querySelector(`label[for="${CSS.escape(inp.id)}"]`); if (l) return l.textContent; }
        const l = inp.closest('label'); if (l) return l.textContent;
        const p = inp.closest('li,[role=radio],[role=checkbox]') || inp.parentElement;
        return p ? p.textContent : '';
      };
      const radios = [...document.querySelectorAll('input[type=radio]')].filter(i => !i.disabled).map(i => ({ i, t: norm(labelOf(i)) }));
      const boxes = [...document.querySelectorAll('input[type=checkbox]')].filter(i => !i.disabled).map(i => ({ i, t: norm(labelOf(i)) }));
      const usedGroups = new Set();
      const groupKey = inp => inp.name || inp;
      const groupOrder = [];
      for (const r of radios) { const gk = groupKey(r.i); if (!groupOrder.includes(gk)) groupOrder.push(gk); }
      const alignByIndex = groupOrder.length > 1 && answers.length === groupOrder.length;

      const markEl = (el, raw) => {
        if (!el) return;
        if (!el.checkVisibility?.()) hidden.push(raw);
        el.classList.add('qh-hl'); el.style.background = 'yellow'; el.style.outline = '2px solid orange';
      };

      // Surligne le(s) élément(s) de texte correspondant (visuel)
      const highlight = raw => {
        const a = norm(raw), img = a.match(/^image\s*(\d+)$/);
        let hits = img ? [...document.querySelectorAll(`[data-qh-img="${img[1]}"]`)] : els.filter(e => norm(e.textContent) === a);
        if (!hits.length && !img && a.length > 2) hits = els.filter(e => { const t = norm(e.textContent); return t.includes(a) && t.length < a.length * 2 + 10; });
        hits = hits.filter(e => !hits.some(o => o !== e && e.contains(o)));
        hits.forEach(e => markEl(e, raw));
        return hits;
      };

      for (let ansIdx = 0; ansIdx < answers.length; ansIdx++) {
        const raw = answers[ansIdx];
        const a = norm(raw); if (!a) continue;

        const img = a.match(/^image\s*(\d+)$/);
        if (img) {
          const hits = highlight(raw);
          if (!doClick) { if (!hits.length) missed.push(raw); continue; }
          const imgEl = document.querySelector(`[data-qh-img="${img[1]}"]`);
          let inp = null, p = imgEl;
          for (let k = 0; k < 6 && p; k++) { inp = p.querySelector?.('input[type=radio],input[type=checkbox]'); if (inp) break; p = p.parentElement; }
          if (inp) { await tick(inp); checked.push(raw); }
          else if (imgEl) { (imgEl.closest('label,button,li,[role=radio]') || imgEl).click(); checked.push(raw); }
          else missed.push(raw);
          continue;
        }

        // Radios : coche le meilleur match de label dans le groupe correspondant (ou premier groupe non utilisé)
        let cand = radios.filter(r => r.t === a);
        if (!cand.length) cand = radios.filter(r => r.t.includes(a) && r.t.length < a.length * 2 + 10);
        let pick = alignByIndex ? cand.find(r => groupKey(r.i) === groupOrder[ansIdx] && !usedGroups.has(groupKey(r.i))) : null;
        if (!pick) pick = cand.find(r => !usedGroups.has(groupKey(r.i))) || (groupOrder.length <= 1 ? cand[0] : null);
        if (pick) {
          const gk = groupKey(pick.i);
          if (!doClick) {
            const lab = (pick.i.id && document.querySelector(`label[for="${CSS.escape(pick.i.id)}"]`)) || pick.i.closest('label');
            markEl(lab || pick.i, raw);
            usedGroups.add(gk);
            continue;
          }
          // HUMANIZE (cible sur la leçon) : fait une erreur si on est "en retard" sur le quota, avec aléa
          if (es.target > 0) {
            es.total++;
            const deficit = es.target * es.total - es.errors;
            if (deficit > 0 && Math.random() < Math.min(1, deficit)) {
              const others = radios.filter(r => groupKey(r.i) === gk && r.i !== pick.i);
              if (others.length) { pick = others[Math.floor(Math.random() * others.length)]; mistakes.push(raw); es.errors++; }
            }
          }
          const lab = (pick.i.id && document.querySelector(`label[for="${CSS.escape(pick.i.id)}"]`)) || pick.i.closest('label');
          markEl(lab || pick.i, raw);
          usedGroups.add(gk); await tick(pick.i); checked.push(raw); continue;
        }

        // Cases à cocher (plusieurs bonnes réponses possibles)
        let cc = boxes.filter(r => r.t === a);
        if (!cc.length) cc = boxes.filter(r => r.t.includes(a) && r.t.length < a.length * 2 + 10);
        if (cc.length) {
          for (const r of cc) {
            const lab = (r.i.id && document.querySelector(`label[for="${CSS.escape(r.i.id)}"]`)) || r.i.closest('label');
            markEl(lab || r.i, raw);
            if (doClick) await tick(r.i);
          }
          if (doClick) checked.push(raw);
          continue;
        }

        // QCM sans input (div/li cliquables)
        const hits = highlight(raw);
        if (!doClick) { if (!hits.length) missed.push(raw); continue; }
        if (hits.length) { const e = hits[0]; (e.closest('label,button,[role=radio],[role=checkbox],[role=button],li,a') || e).click(); checked.push(raw); continue; }
        missed.push(raw);
      }
      return { missed, hidden, checked, mistakes, errState: es };
    },
  });
  return result;
}

// ---------- 4. Lancer les vidéos et attendre la fin ----------
async function playAndWaitVideos(tabId, doWait) {
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId },
    args: [doWait],
    func: async (doWait) => {
      // a) Médias natifs <video>/<audio>
      const native = [...document.querySelectorAll('video, audio')].filter(v => v.src || v.currentSrc || v.querySelector('source'));
      // b) Lecteur custom (global-exam) : bouton play + <progress>
      const customBtns = [...document.querySelectorAll('[data-testid="media-play"]')];

      const napms = ms => new Promise(r => setTimeout(r, ms));
      const volBtn = () => document.querySelector('[data-testid="media-volume"]');
      const soundOn = () => /couper le son|^mute/i.test(volBtn()?.getAttribute('aria-label') || ''); // "Couper le son" = son actif

      // Mute du lecteur custom AVANT de lancer : clique, attend que l'état s'applique, re-vérifie
      if (volBtn() && soundOn()) {
        try { volBtn().click(); } catch {}
        await napms(300);
        if (soundOn()) { try { volBtn().click(); } catch {} await napms(250); } // 2e essai si pas pris
      }
      // Démarrage natif (coupe le son à la source)
      for (const v of native) { try { v.muted = true; v.volume = 0; await v.play(); } catch {} }
      // Démarrage custom
      for (const b of customBtns) { if (b.getAttribute('data-playing') !== 'true') { try { b.click(); } catch {} } }
      // Re-mute après le démarrage : certains lecteurs réactivent le son en lançant la lecture
      await napms(200);
      if (volBtn() && soundOn()) { try { volBtn().click(); } catch {} }

      const total = native.length + customBtns.length;
      if (!total) return { count: 0, waited: false, stalled: false };
      if (!doWait) return { count: total, waited: false, stalled: false };

      // Retrouve la <progress> ou le compteur "mm:ss / mm:ss" associé à un bouton play custom
      const progFor = btn => { let c = btn; for (let k = 0; k < 7 && c; k++) { c = c.parentElement; const p = c?.querySelector('progress'); if (p) return p; } return null; };
      const parseSec = s => {
        const p = s.split(':').map(Number);
        return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1];
      };
      const timerIn = btn => {
        let c = btn;
        for (let k = 0; k < 6 && c; k++) {
          c = c.parentElement;
          if (!c) break;
          const m = (c.innerText || '').match(/(\d{1,2}:\d{2}(?::\d{2})?)\s*\/\s*(\d{1,2}:\d{2}(?::\d{2})?)/);
          if (m) return { cur: parseSec(m[1]), tot: parseSec(m[2]) };
        }
        return null;
      };

      const waiters = [];
      // Attente des médias natifs
      for (const v of native) {
        waiters.push(new Promise(res => {
          if (v.ended || (v.duration && v.currentTime >= v.duration - 0.6)) return res({});
          const done = () => { clearInterval(iv); res({}); };
          v.addEventListener('ended', done, { once: true });
          const iv = setInterval(() => {
            if (v.paused && !v.ended) v.play().catch(() => {});
            if (v.ended || (v.duration && v.currentTime >= v.duration - 0.6)) done();
          }, 1000);
        }));
      }
      // Attente du lecteur custom via le compteur mm:ss / mm:ss (GlobalExam laisse <progress> vide) ou <progress>
      for (const b of customBtns) {
        waiters.push(new Promise(res => {
          const prog = progFor(b);
          let hasPlayed = false, stalls = 0, pausedTicks = 0, resumeTries = 0, maxCur = 0;
          const startTs = Date.now();
          const iv = setInterval(() => {
            const playing = b.getAttribute('data-playing') === 'true';
            if (playing) { hasPlayed = true; pausedTicks = 0; }
            const val = prog ? +prog.value : 0, mx = prog ? +prog.max : 0;
            if (mx > 0 && (mx > 1 ? val >= mx - 1 : val >= mx - 0.02)) { clearInterval(iv); res({}); return; }
            const tm = timerIn(b);
            if (tm) {
              if (tm.cur > maxCur) maxCur = tm.cur;
              if (tm.tot > 0 && tm.cur >= tm.tot - 1) { clearInterval(iv); res({}); return; }
            }
            if (hasPlayed && !playing) {
              if ((tm && tm.tot > 0 && maxCur >= tm.tot - 2) || (!mx && !tm)) { clearInterval(iv); res({}); return; }
              if (++pausedTicks >= 2) {
                if (resumeTries < 2) { resumeTries++; pausedTicks = 0; try { b.click(); } catch {} }
                else { clearInterval(iv); res({}); return; }
              }
            }
            if (!hasPlayed) {
              try { if (!playing) b.click(); } catch {}
              if (++stalls > 8) { clearInterval(iv); res({ stalled: true }); return; } // ~8s sans démarrer
            }
            const limitMs = tm && tm.tot > 0 ? (tm.tot + 15) * 1000 : 600000;
            if (Date.now() - startTs > limitMs) { clearInterval(iv); res({}); }
          }, 1000);
        }));
      }
      const results = await Promise.all(waiters);
      const stalled = results.some(r => r && r.stalled);
      return { count: total, waited: true, stalled };
    },
  });
  return result;
}

// ---------- 5. Détection d'écran (Consignes / Résultats) et clic Suivant / Valider ----------
async function checkScreen(tabId) {
  try {
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const startBtn = document.querySelector('[data-testid="start-activity-button"]');
        if (startBtn && startBtn.checkVisibility?.() && !startBtn.disabled) {
          const label = (startBtn.innerText || 'Démarrer').trim();
          startBtn.scrollIntoView({ block: 'center' });
          startBtn.click();
          return { started: true, startLabel: label, isFinished: false };
        }
        const activeInputs = [...document.querySelectorAll('input[type=radio]:not(:disabled), input[type=checkbox]:not(:disabled), textarea:not(:disabled), input[type=text]:not(:disabled)')]
          .filter(i => {
            if (i.getAttribute('correction-state') === 'ANSWERS') return false;
            const lab = (i.id && document.querySelector(`label[for="${CSS.escape(i.id)}"]`)) || i.closest('label');
            return i.checkVisibility?.() || lab?.checkVisibility?.();
          });
        const finishedWords = /(résultat|score|terminé|termine|félicitation|felicitation|votre note|quiz complété|fin du quiz|completed|your score)/i;
        const isResultUrl = /\/result(?:s)?(?:[/?#]|$)/i.test(location.pathname);
        const hasGrade = !!document.querySelector('[data-testid="your-grade"]')?.checkVisibility?.();
        const isFinished = isResultUrl || hasGrade || (activeInputs.length === 0 && finishedWords.test(document.body.innerText || ''));
        if (isFinished) {
          const nextActBtn = [...document.querySelectorAll('button, a, [role=button]')].find(b => {
            if (b.disabled || b.getAttribute('aria-disabled') === 'true' || !b.checkVisibility?.()) return false;
            const t = (b.innerText || b.getAttribute('aria-label') || '').trim();
            return /\b(activité suivante|exercice suivant|next activity|continuer le parcours|module suivant)\b/i.test(t);
          });
          if (nextActBtn) {
            const label = (nextActBtn.innerText || nextActBtn.getAttribute('aria-label') || 'Activité suivante').trim();
            nextActBtn.scrollIntoView({ block: 'center' });
            nextActBtn.click();
            return { started: false, nextActivity: true, startLabel: label, isFinished: false };
          }
        }
        return { started: false, nextActivity: false, startLabel: null, isFinished };
      },
    });
    return result || { started: false, nextActivity: false, startLabel: null, isFinished: false };
  } catch { return { started: false, nextActivity: false, startLabel: null, isFinished: false }; }
}

async function clickNext(tabId) {
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => {
      const sig = (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 400) + '|' + location.href;
      const finishedWords = /(résultat|score|terminé|termine|félicitation|felicitation|votre note|quiz complété|fin du quiz|completed|your score)/i;
      const activeInputs = [...document.querySelectorAll('input[type=radio]:not(:disabled), input[type=checkbox]:not(:disabled), textarea:not(:disabled), input[type=text]:not(:disabled)')]
        .filter(i => {
          if (i.getAttribute('correction-state') === 'ANSWERS') return false;
          const lab = (i.id && document.querySelector(`label[for="${CSS.escape(i.id)}"]`)) || i.closest('label');
          return i.checkVisibility?.() || lab?.checkVisibility?.();
        });
      const finished = /\/result(?:s)?(?:[/?#]|$)/i.test(location.pathname)
        || !!document.querySelector('[data-testid="your-grade"]')?.checkVisibility?.()
        || (activeInputs.length === 0 && finishedWords.test(document.body.innerText || ''));

      const re = /\b(valider|soumettre|envoyer|suivant|suivante|continuer|question suivante|confirmer|confirm|submit|next|continue|finish|terminer|démarrer|demarrer|commencer|start)\b/i;
      const skipRe = /\b(passer|skip|ignorer|pass)\b/i;
      const cands = [...document.querySelectorAll('button, input[type=submit], input[type=button], a[role=button], [role=button]')]
        .filter(b => {
          if (b.disabled || b.getAttribute('aria-disabled') === 'true') return false;
          if (!b.checkVisibility?.()) return false;
          const label = (b.innerText || b.value || b.getAttribute('aria-label') || b.title || '').trim();
          // Ne jamais cliquer "Passer" (saute la question sans compter la réponse)
          return re.test(label) && !skipRe.test(label);
        });
      // Préfère "valider/submit/confirmer" avant "suivant" si les deux existent sur l'écran
      const pick = cands.sort((a, b) => {
        const score = x => /valider|soumettre|envoyer|confirmer|confirm|submit|finish|terminer/i.test((x.innerText || x.value || '')) ? 0 : 1;
        return score(a) - score(b);
      })[0];
      if (!pick) return { clicked: false, finished, sig, label: null };
      const label = (pick.innerText || pick.value || '').trim();
      pick.scrollIntoView({ block: 'center' });
      pick.click();
      return { clicked: true, finished, sig, label };
    },
  });
  return result;
}

// Indicateur de progression du quiz (« 3 / 12 », « Question 3 sur 12 »…) : donne le vrai total si la page l'affiche
async function readIndicator(tabId) {
  try {
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const el = document.querySelector('[data-testid="page-indicator"]');
        if (!el) return null;
        const txt = (el.getAttribute('aria-label') || '') + ' ' + (el.innerText || el.textContent || '');
        const m = txt.match(/(\d+)\s*(?:\/|sur|of|de)\s*(\d+)/i);
        return m ? { cur: +m[1], total: +m[2], raw: txt.trim().slice(0, 80) } : { cur: null, total: null, raw: txt.trim().slice(0, 80) };
      },
    });
    return result && result.total && result.cur <= result.total ? result : null;
  } catch { return null; }
}

async function pageSig(tabId) {
  try {
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const t = (document.body.innerText || '');
        // Hash du texte COMPLET : distingue blanc 2 vs blanc 3 d'un même texte à trous
        let h = 0; for (let i = 0; i < t.length; i++) { h = (h * 31 + t.charCodeAt(i)) | 0; }
        const ind = document.querySelector('[data-testid="page-indicator"]')?.getAttribute('aria-label') || '';
        return location.href + '|' + h + '|' + t.length + '|' + ind;
      },
    });
    return result;
  } catch { return ''; }
}

async function waitForChange(tabId, oldSig, timeout = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    await sleep(700);
    const s = await pageSig(tabId);
    if (s && s !== oldSig) { await sleep(600); return true; }
  }
  return false;
}

// ---------- Mode manuel : analyser + surligner ----------
async function runManual() {
  const { key, model } = UI.settings();
  UI.update({ status: 'busy', msg: '' });
  log('Analyse en cours...');
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    await revealTranscript(tab.id);
    await revealTabs(tab.id);
    let answers = await askAI(tab, key, model, await scrapePage(tab.id));
    answers = await resolveLetterAnswers(tab.id, answers);
    await closeOverlays(tab.id);
    const { missed, hidden } = await applyAnswers(tab.id, answers, false);
    const ok = answers.length - missed.length;
    log(`${ok}/${answers.length} réponse(s) surlignée(s).`
      + (hidden.length ? '\nMasquées (ouvre l\'onglet/bloc) :\n- ' + hidden.join('\n- ') : '')
      + (missed.length ? '\nNon trouvées :\n- ' + missed.join('\n- ') : ''));
    UI.update({ status: 'idle', msg: `${ok}/${answers.length} surlignée(s)` });
  } catch (e) {
    log('Erreur : ' + e.message);
    UI.update({ status: 'error', msg: 'Erreur · voir Détails' });
  }
}

// ---------- Mode auto : boucle complète ----------
function stopAuto() { running = false; log('Arrêt demandé…', true); }

async function runAuto() {
  const st = UI.settings();
  const { key, model } = st;
  const doWait = !!st.wait;
  const maxQ = Math.max(1, +st.maxQ || 60);
  // Humanizer OFF : aucune erreur volontaire, aucune pause
  const dMin = st.human ? Math.max(0, +st.dMin || 0) : 0;
  const dMax = st.human ? Math.max(dMin, +st.dMax || 0) : 0;
  const errorRate = st.human ? Math.min(1, Math.max(0, (+st.errRate || 0) / 100)) : 0;
  let errState = { total: 0, errors: 0, target: errorRate };
  let checkedSum = 0, answersSum = 0, end = { status: 'idle', msg: 'Arrêté' };
  // Avec le vrai total (indicateur de page) : progression du quiz. Sans : progression de l'étape en cours.
  let ind = null;
  const step = (q, phase, extra = {}) => UI.update({
    q: ind ? ind.cur : q, total: ind ? ind.total : null, phase,
    progress: ind ? Math.min(1, (ind.cur - 1 + phase / 4) / ind.total) : phase / 4, ...extra,
  });

  running = true;
  UI.update({ status: 'running', q: 0, total: null, phase: -1, waitS: 0, checked: 0, answers: 0, errors: 0, progress: 0, msg: '' });
  log('Auto démarré.');
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    let errStreak = 0, stuckStreak = 0, startTries = 0;
    for (let q = 1; q <= maxQ && running; q++) {
      const startSig = await pageSig(tab.id);
      const errSnap = { total: errState.total, errors: errState.errors, target: errState.target };
      try {
        // 0) Écran Consignes ("Démarrer"), "Activité suivante" sur résultats, ou fin définitive
        const scr = await checkScreen(tab.id);
        if (scr.nextActivity) {
          log(`Page de résultats — clic « ${scr.startLabel} ».`, true);
          await waitForChange(tab.id, startSig);
          continue;
        }
        if (scr.isFinished) { log('Fin détectée (page de résultats). ✅', true); end = { status: 'done', msg: 'Terminé' }; break; }
        if (scr.started && startTries < 3) {
          startTries++;
          log(`Écran de démarrage — clic « ${scr.startLabel} ».`, true);
          const changed = await waitForChange(tab.id, startSig);
          if (changed) startTries = 0;
          q--; continue;
        }

        log(`\n── Étape ${q} ──`, true);

        // 1) vidéos / audio
        ind = await readIndicator(tab.id);
        step(q, 0);
        const v = await playAndWaitVideos(tab.id, doWait);
        if (v.count) log(v.stalled ? `⚠ Média non démarré — clique Play une fois à la main.` : (v.waited ? `Média terminé (${v.count}).` : `${v.count} média(s) lancé(s).`), true);
        if (!running) break;

        // 2) réponses
        step(q, 1);
        log('Analyse des réponses…', true);
        await revealTranscript(tab.id);
        await revealTabs(tab.id);
        let answers = await askAI(tab, key, model, await scrapePage(tab.id));
        answers = await resolveLetterAnswers(tab.id, answers); // écoute/photo : phrase -> lettre via transcript
        await closeOverlays(tab.id); // ferme la pop-up transcript avant de cocher/soumettre
        step(q, 2);
        const { missed, checked, mistakes, errState: es } = await applyAnswers(tab.id, answers, true, errState);
        if (es) errState = es;
        checkedSum += checked.length; answersSum += answers.length;
        UI.update({ checked: checkedSum, answers: answersSum, errors: errState.errors });
        log(`${checked.length}/${answers.length} coché(es)`
          + (mistakes.length ? `, ${mistakes.length} erreur(s) volontaire(s)` : '')
          + (errorRate > 0 ? ` [cumul ${errState.errors}/${errState.total} ≈ ${Math.round(100 * errState.errors / Math.max(1, errState.total))}%]` : '')
          + (missed.length ? `, ${missed.length} non trouvée(s)` : '') + '.', true);
        if (!running) break;
        await sleep(600);

        // Délai « humain » aléatoire avant de valider (respecte le temps chronométré)
        step(q, 3);
        if (dMax > 0) {
          const wait = Math.round((dMin + Math.random() * (dMax - dMin)));
          log(`Attente ${wait}s avant validation…`, true);
          for (let s = 0; s < wait && running; s++) { UI.update({ waitS: wait - s }); await sleep(1000); }
          UI.update({ waitS: 0 });
          if (!running) break;
        }

        // 3) submit / suivant
        const before = await pageSig(tab.id);
        const nx = await clickNext(tab.id);
        if (!nx.clicked) {
          if (nx.finished) { log('Fin détectée (page de résultats). ✅', true); end = { status: 'done', msg: 'Terminé' }; }
          else { log('Aucun bouton Suivant/Valider trouvé — arrêt.', true); end = { status: 'error', msg: 'Bouton Suivant introuvable' }; }
          break;
        }
        log(`Clic « ${nx.label} ».`, true);

        // 4) attendre la question suivante (best-effort : on ne casse PAS la boucle si incertain)
        await waitForChange(tab.id, before);
        await sleep(400);
        errStreak = 0;
        if (ind) UI.update({ progress: Math.min(1, ind.cur / ind.total) });

        // Détection d'enlisement : même page 2 fois de suite malgré le clic → on arrête
        const endSig = await pageSig(tab.id);
        if (endSig && endSig === startSig) { if (++stuckStreak >= 2) { log('Page bloquée (pas d\'avancement) — arrêt.', true); end = { status: 'error', msg: 'Page bloquée' }; break; } }
        else stuckStreak = 0;
        if (q === maxQ) end = { status: 'done', msg: `Max ${maxQ} atteint` };
      } catch (e) {
        // Une étape qui plante (ex: page pas prête) ne tue plus la boucle
        log('⚠ ' + e.message + ' — on réessaie…', true);
        errState = errSnap; // ne pas recompter la question dans le quota d'erreurs au retry
        if (++errStreak >= 3) { log('Trop d\'erreurs de suite — arrêt.', true); end = { status: 'error', msg: 'Erreur · voir Détails' }; break; }
        await sleep(1500);
        q--; // retente la même étape
      }
    }
    if (running) log('\nBoucle terminée.', true);
  } catch (e) {
    log('Erreur : ' + e.message, true);
    end = { status: 'error', msg: 'Erreur · voir Détails' };
  } finally {
    running = false;
    UI.update({ ...end, waitS: 0, ...(end.status === 'done' ? { progress: 1 } : {}) });
  }
}

UI.on({ manual: runManual, auto: runAuto, stop: stopAuto });

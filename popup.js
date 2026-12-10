const $ = id => document.getElementById(id);

chrome.storage.local.get(['key', 'model'], s => {
  $('key').value = s.key || '';
  $('model').value = s.model || 'gemini-flash-latest';
});

$('go').onclick = async () => {
  const key = $('key').value.trim();
  const model = $('model').value.trim();
  if (!key) return ($('out').textContent = 'Renseigne ta clé API.');
  chrome.storage.local.set({ key, model });
  $('out').textContent = 'Analyse en cours...';

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    // shortcut: main frame text only (cross-origin iframes not read), the screenshot covers what is visible
    const [{ result: { text, imgSrcs } }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: async () => {
        // Number content images and drop a temporary "[IMAGE n]" marker next to each,
        // so the model knows where every image sits relative to the questions
        document.querySelectorAll('[data-qh-img]').forEach(e => delete e.dataset.qhImg);
        const imgs = [...document.images].filter(i => i.naturalWidth >= 40 && i.naturalHeight >= 40).slice(0, 20);
        const marks = imgs.map((img, i) => {
          img.dataset.qhImg = i;
          const s = document.createElement('span');
          s.textContent = ` [IMAGE ${i}] `;
          img.before(s);
          return s;
        });
        const extras = [];
        const seen = new Set();
        // innerText skips hidden content (inactive tabs, collapsed transcripts...):
        // take each top-most hidden block, i.e. hidden element whose parent is visible
        for (const el of document.body.querySelectorAll('*:not(script):not(style):not(noscript):not(template)')) {
          if (el.checkVisibility() || !el.parentElement?.checkVisibility()) continue;
          const t = el.textContent.replace(/\s+/g, ' ').trim();
          if (t.length > 20 && !seen.has(t)) { seen.add(t); extras.push('[Contenu masqué : autre onglet / transcription]\n' + t); }
        }
        // Subtitles of <audio>/<video> (.vtt files)
        for (const tr of document.querySelectorAll('track[src]')) {
          try {
            const vtt = await (await fetch(tr.src)).text();
            extras.push('[Sous-titres audio/vidéo]\n' + vtt.replace(/^WEBVTT.*$|^\d+$|^.*-->.*$/gm, '').replace(/\n{2,}/g, '\n').trim());
          } catch {}
        }
        // Transcripts first so the 30k cut does not drop them on long pages
        const text = [...extras, document.body.innerText].join('\n\n').slice(0, 30000);
        marks.forEach(s => s.remove());
        return { text, imgSrcs: imgs.map(i => i.currentSrc || i.src) };
      },
    });
    // Fetch images from the extension (host_permissions bypass CORS), as data URLs
    const images = [];
    for (const [i, src] of imgSrcs.entries()) {
      try {
        const b = await (await fetch(src, { credentials: 'include' })).blob();
        // SVG/GIF etc. can make the whole request fail: send only safe formats
        if (!['image/png', 'image/jpeg', 'image/webp'].includes(b.type)) continue;
        const data = await new Promise(res => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(b); });
        images.push({ type: 'text', text: `IMAGE ${i} :` }, { type: 'image_url', image_url: { url: data } });
      } catch {}
    }
    // Screenshot of the visible area: covers images, formulas, canvas
    const shot = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 70 });

    // Gemini exposes an OpenAI-compatible endpoint: same request body, different URL
    const url = model.startsWith('gemini')
      ? 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions'
      : 'https://api.openai.com/v1/chat/completions';
    const req = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify({
        model,
        messages: [
          {
            role: 'system',
            content: 'Tu reçois le texte et une capture d\'une page de QCM/quiz. Réponds uniquement par un tableau JSON contenant le texte de chaque bonne réponse, recopié exactement tel qu\'il est écrit sur la page (pas la lettre seule si le texte existe). Les images de la page sont fournies une par une avec leur numéro, et leur position est marquée [IMAGE n] dans le texte. Si une bonne réponse est une image, mets "IMAGE n". Exemple : ["Paris", "IMAGE 3"]. Il peut y avoir plusieurs questions : donne les bonnes réponses de toutes. Rien d\'autre.',
          },
          {
            role: 'user',
            content: [
              { type: 'text', text: 'Texte de la page :\n' + text },
              { type: 'text', text: 'Capture de la partie visible :' },
              { type: 'image_url', image_url: { url: shot } },
              ...images,
            ],
          },
        ],
      }),
    };
    // Retry on overload (503) / rate limit (429): 4 attempts, waits 2s, 4s, 8s
    let r;
    for (let i = 0; i < 4; i++) {
      r = await fetch(url, req);
      if (r.status !== 503 && r.status !== 429) break;
      if (i < 3) {
        $('out').textContent = `Serveur surchargé, nouvel essai ${i + 2}/4...`;
        await new Promise(res => setTimeout(res, 2000 * 2 ** i));
      }
    }
    // Raw text first: Gemini errors can be an array or non-JSON
    const body = await r.text();
    if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + body.slice(0, 500));
    const j = JSON.parse(body);
    const content = j.choices[0].message.content;
    const m = content.match(/\[[\s\S]*\]/);
    if (!m) throw new Error('Réponse illisible : ' + content.slice(0, 300));
    const answers = JSON.parse(m[0]).map(String);

    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      args: [answers],
      func: answers => {
        // Clear highlights from a previous run
        document.querySelectorAll('.qh-hl').forEach(e => {
          e.classList.remove('qh-hl');
          e.style.background = e.style.outline = '';
        });
        const norm = s => s.toLowerCase().replace(/\s+/g, ' ').trim();
        const els = [...document.body.querySelectorAll('*:not(script):not(style)')];
        const missed = [], hidden = [];
        for (const raw of answers) {
          const a = norm(raw);
          if (!a) continue;
          const img = a.match(/^image\s*(\d+)$/);
          let hits = img
            ? [...document.querySelectorAll(`[data-qh-img="${img[1]}"]`)]
            : els.filter(e => norm(e.textContent) === a);
          // Fallback: element containing the answer with little extra text (e.g. "B. Paris")
          if (!hits.length && !img) hits = els.filter(e => { const t = norm(e.textContent); return t.includes(a) && t.length < a.length * 2 + 10; });
          // Keep the deepest elements only
          hits = hits.filter(e => !hits.some(o => o !== e && e.contains(o)));
          if (!hits.length) { missed.push(raw); continue; }
          // Highlight in an inactive tab is invisible: tell the user
          if (!hits.some(e => e.checkVisibility())) hidden.push(raw);
          hits.forEach(e => {
            e.classList.add('qh-hl');
            e.style.background = 'yellow';
            e.style.outline = '2px solid orange';
          });
        }
        return { missed, hidden };
      },
    });
    const { missed, hidden } = result;
    $('out').textContent = `${answers.length - missed.length}/${answers.length} réponse(s) surlignée(s).`
      + (hidden.length ? '\nSurlignées dans un onglet/bloc masqué (ouvre-le pour les voir) :\n- ' + hidden.join('\n- ') : '')
      + (missed.length ? '\nNon trouvées sur la page :\n- ' + missed.join('\n- ') : '');
  } catch (e) {
    $('out').textContent = 'Erreur : ' + e.message;
  }
};

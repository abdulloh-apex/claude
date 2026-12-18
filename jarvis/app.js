/* J.A.R.V.I.S. — voice assistant that runs in the browser.
   Listening: Web Speech API. Talking: speechSynthesis with the deepest male voice found.
   Real conversation: Gemini, with a key the user pastes (kept in localStorage only). */
(() => {
  const $ = (id) => document.getElementById(id);
  const store = {
    get(k, d) { try { const v = localStorage.getItem('jarvis.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { localStorage.setItem('jarvis.' + k, JSON.stringify(v)); }
  };

  /* ---------- settings ---------- */
  const S = {
    voice: store.get('voice', ''),
    pitch: store.get('pitch', 0.7),
    rate: store.get('rate', 0.95),
    name: store.get('name', ''),
    owner: store.get('owner', 'Abdulloh'),
    city: store.get('city', ''),
    key: store.get('key', ''),
    wake: store.get('wake', false)
  };
  const callMe = () => (S.name || 'sir').trim();

  /* ---------- UI helpers ---------- */
  const body = document.body;
  function setState(s, label) {
    body.classList.remove('listening', 'speaking', 'thinking');
    if (s) body.classList.add(s);
    $('state').textContent = label || ({ listening: 'Listening', speaking: 'Speaking', thinking: 'Thinking' }[s] || (S.wake ? 'Awaiting "Jarvis"' : 'Standing by'));
  }
  let history = store.get('history', []);
  function addMsg(who, text, link) {
    const d = document.createElement('div');
    d.className = 'msg ' + who;
    const w = document.createElement('span');
    w.className = 'who'; w.textContent = who === 'you' ? 'YOU' : 'JARVIS';
    d.appendChild(w);
    d.appendChild(document.createTextNode(text));
    if (link) {
      const a = document.createElement('a');
      a.className = 'open'; a.href = link.url; a.target = '_blank'; a.rel = 'noopener';
      a.textContent = link.label || 'Open';
      d.appendChild(document.createElement('br')); d.appendChild(a);
    }
    $('log').appendChild(d);
    $('log').scrollTop = $('log').scrollHeight;
  }
  function renderHistory() {
    $('log').innerHTML = '';
    history.slice(-30).forEach(m => addMsg(m.role === 'user' ? 'you' : 'jarvis', m.text));
  }
  function remember(role, text) {
    history.push({ role, text });
    history = history.slice(-40);
    store.set('history', history);
  }

  /* ---------- clock ---------- */
  function tick() {
    $('clock').textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  tick(); setInterval(tick, 10000);

  /* ---------- voice out ---------- */
  const synth = window.speechSynthesis;
  let voices = [];
  const PREFERRED = ['google uk english male', 'ryan', 'guy', 'christopher', 'andrew', 'brian', 'davis', 'george',
    'thomas', 'roger', 'eric', 'steffan', 'tony', 'jason', 'daniel', 'arthur', 'oliver', 'david', 'mark',
    'alex', 'aaron', 'fred', 'gordon', 'rishi', 'james'];
  const FEMALE = ['female', 'zira', 'hazel', 'susan', 'samantha', 'karen', 'victoria', 'moira', 'tessa', 'jenny',
    'aria', 'sonia', 'libby', 'emma', 'ava', 'michelle', 'natasha', 'clara', 'nancy', 'serena', 'kate', 'fiona',
    'google us english', 'heera', 'catherine', 'linda', 'sara', 'amy', 'joanna', 'salli', 'kimberly', 'ivy', 'allison'];
  function scoreVoice(v) {
    const n = v.name.toLowerCase();
    if (!/^en/i.test(v.lang)) return -1;
    if (FEMALE.some(f => n.includes(f))) return 0;
    let s = 5;
    const i = PREFERRED.findIndex(p => n.includes(p));
    if (i >= 0) s += 100 - i;
    if (n.includes('male')) s += 60;
    if (/natural|online|neural/.test(n)) s += 15;
    if (/en-gb/i.test(v.lang)) s += 8;
    return s;
  }
  function loadVoices() {
    voices = synth ? synth.getVoices() : [];
    const sel = $('voiceSel');
    sel.innerHTML = '';
    const ranked = voices.filter(v => /^en/i.test(v.lang)).sort((a, b) => scoreVoice(b) - scoreVoice(a));
    const others = voices.filter(v => !/^en/i.test(v.lang));
    [...ranked, ...others].forEach(v => {
      const o = document.createElement('option');
      o.value = v.voiceURI; o.textContent = `${v.name} (${v.lang})`;
      sel.appendChild(o);
    });
    if (!S.voice || !voices.some(v => v.voiceURI === S.voice)) {
      if (ranked[0]) S.voice = ranked[0].voiceURI;
    }
    sel.value = S.voice;
  }
  if (synth) { loadVoices(); synth.onvoiceschanged = loadVoices; }
  const pickVoice = () => voices.find(v => v.voiceURI === S.voice) || null;

  let speakingNow = false;
  function cleanForSpeech(t) {
    return t.replace(/https?:\/\/\S+/g, '').replace(/[*#_`>~]/g, '').replace(/\s+/g, ' ').trim();
  }
  function speak(text) {
    return new Promise(resolve => {
      if (!synth) return resolve();
      synth.cancel();
      const clean = cleanForSpeech(text);
      if (!clean) return resolve();
      // Chrome stops long utterances, so speak sentence by sentence.
      const parts = clean.match(/[^.!?]+[.!?]*/g) || [clean];
      const chunks = [];
      parts.forEach(p => {
        p = p.trim(); if (!p) return;
        if (chunks.length && (chunks[chunks.length - 1] + ' ' + p).length < 180) chunks[chunks.length - 1] += ' ' + p;
        else chunks.push(p);
      });
      pauseListening();
      speakingNow = true; setState('speaking');
      let i = 0;
      const next = () => {
        if (i >= chunks.length) { speakingNow = false; setState(); resumeListening(); return resolve(); }
        const u = new SpeechSynthesisUtterance(chunks[i++]);
        const v = pickVoice(); if (v) { u.voice = v; u.lang = v.lang; } else u.lang = 'en-GB';
        u.pitch = S.pitch; u.rate = S.rate;
        u.onboundary = () => { pulse = 1; };
        u.onend = next;
        u.onerror = () => { speakingNow = false; setState(); resumeListening(); resolve(); };
        synth.speak(u);
      };
      next();
    });
  }
  function stopTalking() { if (synth) synth.cancel(); speakingNow = false; setState(); resumeListening(); }

  /* ---------- reply ---------- */
  async function respond(text, link) {
    addMsg('jarvis', text, link);
    remember('model', text);
    await speak(text);
  }
  function openSite(url, label) {
    let w = null;
    try { w = window.open(url, '_blank', 'noopener'); } catch {}
    return { url, label: label || 'Open it' };
  }

  /* ---------- skills ---------- */
  const NUM = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
    eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, 'forty-five': 45, fifty: 50, sixty: 60, half: 0.5 };
  const toNum = (w) => (w in NUM ? NUM[w] : parseFloat(w));
  const unitMs = (u) => u.startsWith('sec') ? 1000 : u.startsWith('hour') ? 3600000 : 60000;
  const plural = (n, u) => `${n} ${u.replace(/s$/, '')}${n === 1 ? '' : 's'}`;

  const timers = [];
  function beep() {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      [0, 0.35, 0.7].forEach(t => {
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.frequency.value = 880; o.connect(g); g.connect(ctx.destination);
        g.gain.setValueAtTime(0.25, ctx.currentTime + t); g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + t + 0.3);
        o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.3);
      });
    } catch {}
  }
  function addTimer(ms, label, message) {
    const id = setTimeout(() => {
      beep();
      const i = timers.findIndex(t => t.id === id); if (i >= 0) timers.splice(i, 1);
      respond(message);
    }, ms);
    timers.push({ id, label, at: Date.now() + ms });
  }

  const SITES = {
    youtube: 'https://www.youtube.com', google: 'https://www.google.com', gmail: 'https://mail.google.com',
    telegram: 'https://web.telegram.org', github: 'https://github.com', 'khan academy': 'https://www.khanacademy.org',
    tryhackme: 'https://tryhackme.com', 'try hack me': 'https://tryhackme.com', chatgpt: 'https://chat.openai.com',
    claude: 'https://claude.ai', maps: 'https://maps.google.com', 'google maps': 'https://maps.google.com',
    spotify: 'https://open.spotify.com', instagram: 'https://www.instagram.com', tiktok: 'https://www.tiktok.com',
    netflix: 'https://www.netflix.com', translate: 'https://translate.google.com', 'google translate': 'https://translate.google.com',
    wikipedia: 'https://www.wikipedia.org', chess: 'https://www.chess.com', roblox: 'https://www.roblox.com',
    classroom: 'https://classroom.google.com', 'google classroom': 'https://classroom.google.com', drive: 'https://drive.google.com'
  };

  const JOKES = [
    "I would tell you a joke about UDP, sir, but you might not get it.",
    "Why do programmers prefer dark mode? Because light attracts bugs.",
    "I asked the Wi-Fi for a date. It said we had no connection.",
    "There are ten kinds of people, sir. Those who understand binary, and those who do not.",
    "Why did the computer go to the doctor? It had a virus. I, naturally, am in perfect health.",
    "Why was the math book sad? It had too many problems. I offer my condolences.",
    "A hacker walks into a bar. Then into the cellar. Then into the server room. Security has been notified.",
    "Why don't skeletons fight each other? They don't have the guts. Unlike you at judo, sir."
  ];

  const WMO = { 0: 'clear skies', 1: 'mostly clear skies', 2: 'partly cloudy skies', 3: 'overcast skies', 45: 'fog', 48: 'freezing fog',
    51: 'light drizzle', 53: 'drizzle', 55: 'heavy drizzle', 56: 'freezing drizzle', 57: 'freezing drizzle', 61: 'light rain', 63: 'rain',
    65: 'heavy rain', 66: 'freezing rain', 67: 'freezing rain', 71: 'light snow', 73: 'snow', 75: 'heavy snow', 77: 'snow grains',
    80: 'rain showers', 81: 'rain showers', 82: 'violent rain showers', 85: 'snow showers', 86: 'heavy snow showers',
    95: 'a thunderstorm', 96: 'a thunderstorm with hail', 99: 'a thunderstorm with hail' };

  async function getCoords(city) {
    if (city) {
      const r = await fetch('https://geocoding-api.open-meteo.com/v1/search?count=1&language=en&name=' + encodeURIComponent(city));
      const j = await r.json();
      if (!j.results || !j.results[0]) throw new Error('nocity');
      const p = j.results[0];
      return { lat: p.latitude, lon: p.longitude, name: p.name };
    }
    return new Promise((res, rej) => {
      if (!navigator.geolocation) return rej(new Error('nogeo'));
      navigator.geolocation.getCurrentPosition(
        p => res({ lat: p.coords.latitude, lon: p.coords.longitude, name: 'your area' }),
        () => rej(new Error('nogeo')), { timeout: 8000 });
    });
  }
  async function weather(city) {
    let c;
    try { c = await getCoords(city || S.city); }
    catch (e) {
      if (e.message === 'nocity') return respond(`I couldn't find a place called ${city}, ${callMe()}.`);
      try { c = await getCoords('Horsham, Pennsylvania'); c.name = 'Horsham'; } catch { return respond(`The weather service isn't answering, ${callMe()}.`); }
    }
    try {
      const r = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${c.lat}&longitude=${c.lon}` +
        '&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max' +
        '&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=auto&forecast_days=1');
      const j = await r.json();
      const cur = j.current, d = j.daily;
      const desc = WMO[cur.weather_code] || 'mixed conditions';
      respond(`Currently ${Math.round(cur.temperature_2m)} degrees in ${c.name} with ${desc}, feels like ${Math.round(cur.apparent_temperature)}. ` +
        `Today's high is ${Math.round(d.temperature_2m_max[0])} and the low ${Math.round(d.temperature_2m_min[0])}, ` +
        `with a ${d.precipitation_probability_max[0] ?? 0} percent chance of precipitation.` +
        (cur.temperature_2m < 40 ? ` I'd recommend a jacket, ${callMe()}.` : ''));
    } catch { respond(`The weather service isn't answering right now, ${callMe()}.`); }
  }

  function greeting() {
    const h = new Date().getHours();
    return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  }

  // Returns true if a built-in skill handled the command.
  async function skills(raw) {
    const t = raw.toLowerCase().replace(/[.,!?]/g, '').replace(/\s+/g, ' ').trim();
    let m;

    if (/^(stop|cancel|be quiet|shut up|quiet|enough|never mind|nevermind)$/.test(t)) { stopTalking(); return true; }

    if (/(cancel|stop|clear) (all )?(the |my )?(timers?|reminders?)/.test(t)) {
      timers.forEach(x => clearTimeout(x.id)); const n = timers.length; timers.length = 0;
      await respond(n ? `Cancelled ${plural(n, 'timer')}, ${callMe()}.` : `There were no timers running, ${callMe()}.`); return true;
    }
    if (/how (much|long).*(left|remaining)|timers? (status|left)/.test(t)) {
      if (!timers.length) { await respond(`No timers running, ${callMe()}.`); return true; }
      const x = timers[0], s = Math.max(0, Math.round((x.at - Date.now()) / 1000));
      await respond(`Your ${x.label} has ${s >= 60 ? plural(Math.floor(s / 60), 'minute') + ' and ' : ''}${plural(s % 60, 'second')} left.`); return true;
    }

    m = t.match(/remind me (?:to )?(.+?) in (\w+(?:-\w+)?) (seconds?|minutes?|hours?)$/) ||
        t.match(/in (\w+(?:-\w+)?) (seconds?|minutes?|hours?) remind me (?:to )?(.+)$/);
    if (m) {
      let what, n, u;
      if (t.startsWith('in ')) { n = toNum(m[1]); u = m[2]; what = m[3]; } else { what = m[1]; n = toNum(m[2]); u = m[3]; }
      if (!isNaN(n)) {
        addTimer(n * unitMs(u), 'reminder', `${callMe()[0].toUpperCase() + callMe().slice(1)}, you asked me to remind you to ${what}.`);
        await respond(`Very well. I'll remind you to ${what} in ${plural(n, u)}.`); return true;
      }
    }

    m = t.match(/(?:timer|countdown).*?(\w+(?:-\w+)?|\d+(?:\.\d+)?) (seconds?|minutes?|hours?)/) ||
        t.match(/(\w+(?:-\w+)?|\d+(?:\.\d+)?) (seconds?|minutes?|hours?) timer/);
    if (m) {
      const n = toNum(m[1]);
      if (!isNaN(n)) {
        const label = `${plural(n, m[2])} timer`;
        addTimer(n * unitMs(m[2]), label, `${callMe()[0].toUpperCase() + callMe().slice(1)}, your ${label} is done.`);
        await respond(`Timer set for ${plural(n, m[2])}. Keep this page open, ${callMe()}.`); return true;
      }
    }

    if (/what(?:'s| is)? the time|what time is it|^time$|tell me the time/.test(t)) {
      await respond(`It's ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}, ${callMe()}.`); return true;
    }
    if (/what(?:'s| is)? (?:the |today'?s )?date|what day is (?:it|today)|today'?s date/.test(t)) {
      await respond(`Today is ${new Date().toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}.`); return true;
    }

    if (/weather|temperature|forecast|is it (cold|hot|raining|snowing)/.test(t)) {
      m = t.match(/(?:weather|temperature|forecast)(?: like)? (?:in|for|at) (.+?)(?: today| tomorrow| right now| now)?$/);
      setState('thinking'); await weather(m ? m[1] : ''); return true;
    }

    if (/joke|make me laugh|something funny/.test(t)) {
      await respond(JOKES[Math.floor(Math.random() * JOKES.length)]); return true;
    }

    m = t.match(/^(?:play|put on) (.+?)(?: on youtube)?$/) || t.match(/^(?:search )?youtube (?:for )?(.+)$/) || t.match(/^search (?:for )?(.+) on youtube$/);
    if (m && !/^(some )?music$/.test(m[1]) || (m && /youtube/.test(t))) {
      const q = m[1];
      await respond(`Pulling up ${q} on YouTube, ${callMe()}.`, openSite('https://www.youtube.com/results?search_query=' + encodeURIComponent(q), 'Open YouTube'));
      return true;
    }

    m = t.match(/^(?:open|launch|go to|start|pull up) (?:up )?(?:the )?(.+?)(?: website| site| app| for me| please)?$/);
    if (m) {
      const name = m[1].replace(/\.com$/, '');
      const url = SITES[name] || (/\./.test(m[1]) ? 'https://' + m[1].replace(/\s/g, '') : null);
      if (url) { await respond(`Opening ${name}, ${callMe()}.`, openSite(url, 'Open ' + name)); return true; }
    }

    m = t.match(/^(?:google|search(?: google)?(?: for)?|look up|search the web for) (.+)$/);
    if (m) {
      await respond(`Searching for ${m[1]}.`, openSite('https://www.google.com/search?q=' + encodeURIComponent(m[1]), 'See results'));
      return true;
    }

    if (/^(hello|hi|hey)( there)?( jarvis)?$/.test(t)) { await greet(); return true; }
    if (!S.key) {
      if (/^(yo|good (morning|afternoon|evening))( jarvis)?$/.test(t)) { await respond(`${greeting()}, ${callMe()}. How may I assist you?`); return true; }
      if (/who are you|what(?:'s| is) your name|introduce yourself/.test(t)) { await respond(`I am JARVIS, Just A Rather Very Intelligent System. At your service, ${callMe()}.`); return true; }
      if (/how are you/.test(t)) { await respond(`All systems are running at full capacity, ${callMe()}. Thank you for asking.`); return true; }
      if (/thank/.test(t)) { await respond(`Always a pleasure, ${callMe()}.`); return true; }
      if (/what can you do|help/.test(t)) { await respond(helpText()); return true; }
    }
    return false;
  }

  function helpText() {
    return `I can tell you the time and date, check the weather, set timers and reminders, open websites, search Google and YouTube, and tell jokes. ` +
      (S.key ? `I can also answer any question you like, ${callMe()}.` : `Add a Gemini key in settings and I can hold a proper conversation, ${callMe()}.`);
  }

  /* ---------- Gemini brain ---------- */
  let model = store.get('model', 'gemini-2.5-flash');
  async function think(userText) {
    setState('thinking');
    const sys = `You are J.A.R.V.I.S., the AI butler from Iron Man: calm, polite, British, quietly witty and very capable. ` +
      `You are talking out loud to ${S.name || 'your user'}; address them as "${callMe()}" now and then. ` +
      `Your replies are spoken by a text-to-speech voice, so answer in plain sentences with no markdown, lists, emoji or links, ` +
      `and keep it short: one to three sentences unless they ask for more detail. ` +
      `The user is a student who lives near Horsham, Pennsylvania, learns English, cyber security and math, and does judo and sambo. ` +
      `If they ask to learn something, explain it simply. Keep everything friendly and appropriate for a teenager. ` +
      `Right now it is ${new Date().toLocaleString([], { dateStyle: 'full', timeStyle: 'short' })}.`;
    const contents = history.slice(-16).map(m => ({ role: m.role === 'user' ? 'user' : 'model', parts: [{ text: m.text }] }));
    const req = (mdl) => fetch(`https://generativelanguage.googleapis.com/v1beta/models/${mdl}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': S.key },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: sys }] },
        contents,
        generationConfig: { temperature: 0.8, maxOutputTokens: 400, ...(mdl.includes('2.5') ? { thinkingConfig: { thinkingBudget: 0 } } : {}) }
      })
    });
    try {
      let r = await req(model);
      if (r.status === 404 || r.status === 400 && model !== 'gemini-2.0-flash') {
        const alt = 'gemini-2.0-flash';
        const r2 = await req(alt);
        if (r2.ok) { model = alt; store.set('model', alt); r = r2; }
      }
      if (r.status === 400 || r.status === 401 || r.status === 403) return respond(`Google refused that key, ${callMe()}. Please check the Gemini key in settings.`);
      if (r.status === 429) return respond(`I've reached Gemini's free limit for the moment, ${callMe()}. Try again in a minute.`);
      const j = await r.json();
      const out = j?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('').trim();
      if (!out) return respond(`I'm afraid I can't answer that one, ${callMe()}.`);
      return respond(out);
    } catch {
      return respond(`I can't reach my servers right now, ${callMe()}. Check the internet connection.`);
    }
  }

  async function handle(text) {
    text = text.trim();
    if (!text) return;
    $('transcript').textContent = '“' + text + '”';
    addMsg('you', text);
    remember('user', text);
    if (await skills(text)) return;
    if (S.key) return think(text);
    const q = encodeURIComponent(text);
    respond(`I'll need a Gemini key in settings to answer questions like that, ${callMe()}. Here's a Google search in the meantime.`,
      { url: 'https://www.google.com/search?q=' + q, label: 'Search Google' });
  }

  /* ---------- voice ID (a fun greeting, not security) ---------- */
  const Voice = {
    ctx: null, an: null, stream: null, frames: [], level: 0, off: false,
    profile: store.get('voiceprint', null),
    async start() {
      if (this.stream || this.off || !navigator.mediaDevices) return !!this.stream;
      try {
        this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
        this.ctx = new (window.AudioContext || window.webkitAudioContext)();
        if (this.ctx.state === 'suspended') await this.ctx.resume();
        this.an = this.ctx.createAnalyser(); this.an.fftSize = 2048; this.an.smoothingTimeConstant = 0.2;
        this.ctx.createMediaStreamSource(this.stream).connect(this.an);
        this.fd = new Float32Array(this.an.frequencyBinCount); this.td = new Float32Array(this.an.fftSize);
        const sr = this.ctx.sampleRate, nb = this.an.frequencyBinCount;
        this.edges = []; for (let i = 0; i <= 24; i++) this.edges.push(Math.round(100 * Math.pow(50, i / 24) / (sr / 2) * nb));
        this.timer = setInterval(() => this.frame(), 30);
        return true;
      } catch { this.stream = null; return false; }
    },
    stop() { clearInterval(this.timer); if (this.stream) this.stream.getTracks().forEach(t => t.stop()); this.stream = null; if (this.ctx) this.ctx.close(); this.ctx = null; this.level = 0; },
    frame() {
      this.an.getFloatTimeDomainData(this.td);
      let e = 0; for (const x of this.td) e += x * x; const rms = Math.sqrt(e / this.td.length);
      this.level = Math.min(1, rms * 12);
      const now = performance.now();
      this.frames = this.frames.filter(f => now - f.t < 6000);
      if (rms < 0.012) return;
      this.an.getFloatFrequencyData(this.fd);
      const bands = [];
      for (let i = 0; i < 24; i++) {
        let s = 0, n = 0; for (let k = this.edges[i]; k <= Math.max(this.edges[i], this.edges[i + 1] - 1); k++) { s += this.fd[k]; n++; }
        bands.push(s / n);
      }
      const mean = bands.reduce((a, b) => a + b, 0) / 24;
      this.frames.push({ t: now, bands: bands.map(b => b - mean), pitch: this.pitch() });
    },
    pitch() {
      const sr = this.ctx.sampleRate, td = this.td, minL = Math.floor(sr / 400), maxL = Math.floor(sr / 70);
      let best = 0, bestL = 0;
      for (let L = minL; L <= maxL; L++) {
        let c = 0; for (let i = 0; i + L < td.length; i += 2) c += td[i] * td[i + L];
        if (c > best) { best = c; bestL = L; }
      }
      return bestL ? sr / bestL : 0;
    },
    vectorSince(ms) {
      const now = performance.now(), fr = this.frames.filter(f => now - f.t < ms);
      if (fr.length < 8) return null;
      const bands = Array(24).fill(0); fr.forEach(f => f.bands.forEach((b, i) => bands[i] += b / fr.length));
      const ps = fr.map(f => f.pitch).filter(p => p > 70 && p < 400).sort((a, b) => a - b);
      return { bands, pitch: ps.length ? ps[Math.floor(ps.length / 2)] : 0 };
    },
    score(a, b) {
      let d = 0, na = 0, nb = 0; for (let i = 0; i < 24; i++) { d += a.bands[i] * b.bands[i]; na += a.bands[i] ** 2; nb += b.bands[i] ** 2; }
      const cos = d / (Math.sqrt(na * nb) || 1);
      const oct = a.pitch && b.pitch ? Math.abs(Math.log2(a.pitch / b.pitch)) : 0;
      return cos * (1 - Math.min(0.7, oct * 1.2));
    },
    // true = sounds like the owner, false = someone else, null = can't tell
    identify() {
      if (!this.profile) return null;
      const v = this.vectorSince(4500);
      if (!v) return null;
      return this.score(v, this.profile) >= this.profile.threshold;
    }
  };

  function greet() {
    const id = Voice.identify();
    if (id === false) return respond(`Hello. I don't believe we've met. Who are you?`);
    return respond(`Hello, ${S.owner || callMe()}. ${id ? 'Good to hear your voice. ' : ''}How may I help?`);
  }

  async function enroll() {
    const out = $('enrollStatus'), btn = $('enrollBtn');
    btn.disabled = true;
    const wasWake = S.wake; pauseListening();
    if (!(await Voice.start())) { out.textContent = 'I need the microphone for this. Allow it and try again.'; btn.disabled = false; if (wasWake) resumeListening(); return; }
    const phrases = ['Hello Jarvis', 'Jarvis, what is the weather today?', `This is ${S.owner || 'me'} speaking, remember my voice.`];
    const vecs = [];
    for (let i = 0; i < phrases.length; i++) {
      for (let c = 3; c > 0; c--) { out.textContent = `Get ready (${c})…  Say: "${phrases[i]}"`; await new Promise(r => setTimeout(r, 700)); }
      Voice.frames = [];
      out.textContent = `🔴 Speak now: "${phrases[i]}"`;
      await new Promise(r => setTimeout(r, 3500));
      const v = Voice.vectorSince(3600);
      if (!v) { out.textContent = `I didn't hear enough. Speak a bit louder and press the button again.`; btn.disabled = false; if (wasWake) resumeListening(); return; }
      vecs.push(v);
    }
    const prof = { bands: Array(24).fill(0), pitch: 0 };
    vecs.forEach(v => { v.bands.forEach((b, i) => prof.bands[i] += b / vecs.length); prof.pitch += v.pitch / vecs.length; });
    const self = vecs.map(v => Voice.score(v, prof));
    prof.threshold = Math.max(0.55, Math.min(0.93, Math.min(...self) - 0.07));
    Voice.profile = prof; store.set('voiceprint', prof);
    out.textContent = `Done. I know your voice now, ${S.owner || callMe()}.`;
    btn.disabled = false; btn.textContent = 'Re-teach my voice';
    if (wasWake) resumeListening();
    speak(`Voice profile saved. Hello, ${S.owner || callMe()}.`);
  }

  /* ---------- voice in ---------- */
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let rec = null, mode = null, pttText = '', awaitingCommand = 0, paused = false, wantPTT = false;

  function makeRec(continuous) {
    const r = new SR();
    r.lang = 'en-US';
    r.interimResults = true;
    r.continuous = continuous;
    r.maxAlternatives = 1;
    return r;
  }

  function startPTT() {
    if (!SR) return noSR();
    stopTalking();
    if (rec) { try { rec.abort(); } catch {} rec = null; }
    mode = 'ptt'; pttText = ''; wantPTT = true;
    Voice.start();
    rec = makeRec(true);
    rec.onresult = (e) => {
      let fin = '', interim = '';
      for (let i = 0; i < e.results.length; i++) {
        if (e.results[i].isFinal) fin += e.results[i][0].transcript; else interim += e.results[i][0].transcript;
      }
      pttText = fin;
      $('transcript').textContent = (fin + ' ' + interim).trim() || '…';
    };
    rec.onerror = (e) => { if (e.error === 'audio-capture' && Voice.stream) { Voice.stop(); Voice.off = true; } if (e.error === 'not-allowed' || e.error === 'service-not-allowed') micBlocked(); };
    rec.onend = () => {
      rec = null; mode = null; setState();
      const said = pttText || ($('transcript').textContent.replace(/^…$/, '').replace(/[“”]/g, ''));
      pttText = '';
      if (said && said !== 'Listening…') handle(said);
      else if (S.wake) resumeListening();
    };
    try { rec.start(); setState('listening'); $('transcript').textContent = 'Listening…'; } catch {}
  }
  function stopPTT() {
    wantPTT = false;
    if (mode === 'ptt' && rec) { try { rec.stop(); } catch {} }
  }

  function startWake() {
    if (!SR || !S.wake || speakingNow || mode === 'ptt' || paused) return;
    if (rec) return;
    mode = 'wake';
    Voice.start();
    rec = makeRec(true);
    rec.onresult = (e) => {
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const txt = e.results[i][0].transcript.trim();
        const low = txt.toLowerCase();
        if (!e.results[i].isFinal) {
          if (/jarvis|travis|jervis/.test(low) || awaitingCommand > Date.now()) { setState('listening'); $('transcript').textContent = txt; }
          continue;
        }
        if (awaitingCommand > Date.now()) { awaitingCommand = 0; handle(txt); return; }
        const m = low.match(/(?:jarvis|travis|jervis|javis)[,.!?]?\s*(.*)$/);
        if (m) {
          const cmd = txt.slice(txt.length - m[1].length).trim();
          if (cmd.length > 1) handle(cmd);
          else { awaitingCommand = Date.now() + 9000; if (/hello|hi|hey/.test(low)) greet(); else respond(`Yes, ${callMe()}?`); }
          return;
        } else setState();
      }
    };
    rec.onerror = (e) => {
      if (e.error === 'audio-capture' && Voice.stream) { Voice.stop(); Voice.off = true; }
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { S.wake = false; store.set('wake', false); $('wakeToggle').checked = false; micBlocked(); }
    };
    rec.onend = () => {
      rec = null; if (mode === 'wake') mode = null;
      if (S.wake && !speakingNow && !paused) setTimeout(startWake, 250);
    };
    try { rec.start(); setState(null); } catch { rec = null; }
  }
  function pauseListening() {
    paused = true;
    if (mode === 'wake' && rec) { try { rec.abort(); } catch {} rec = null; mode = null; }
  }
  function resumeListening() {
    paused = false;
    if (S.wake) setTimeout(startWake, 350);
  }

  function noSR() {
    respond(`This browser can't hear me, ${callMe()}. Please use Google Chrome or Edge. You can still type below.`);
  }
  function micBlocked() {
    respond(`I don't have permission to use the microphone, ${callMe()}. Click the lock icon next to the address bar and allow the microphone.`);
  }

  /* ---------- controls ---------- */
  const talk = $('talkBtn');
  let pressT = 0;
  talk.addEventListener('pointerdown', (e) => { e.preventDefault(); pressT = Date.now(); if (mode === 'ptt') return stopPTT(); startPTT(); $('talkLabel').textContent = 'Listening…'; });
  const release = () => {
    $('talkLabel').textContent = 'Hold to talk';
    // A quick tap keeps listening until you stop talking or tap again.
    if (Date.now() - pressT < 350) { $('talkLabel').textContent = 'Tap to stop'; return; }
    stopPTT();
  };
  talk.addEventListener('pointerup', release);
  talk.addEventListener('pointerleave', (e) => { if (e.buttons) release(); });
  talk.addEventListener('contextmenu', e => e.preventDefault());

  let spaceDown = false;
  document.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && !spaceDown && !/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName) && $('panel').classList.contains('hidden')) {
      e.preventDefault(); spaceDown = true; startPTT();
    }
    if (e.key === 'Escape') stopTalking();
  });
  document.addEventListener('keyup', (e) => { if (e.code === 'Space' && spaceDown) { spaceDown = false; stopPTT(); } });

  $('wakeToggle').checked = S.wake;
  $('wakeToggle').addEventListener('change', (e) => {
    S.wake = e.target.checked; store.set('wake', S.wake);
    if (S.wake) { if (!SR) { S.wake = false; e.target.checked = false; return noSR(); } startWake(); respond(`Wake word on. Just say "Jarvis" when you need me, ${callMe()}.`); }
    else { if (mode === 'wake' && rec) { try { rec.abort(); } catch {} } setState(); }
  });

  $('typeForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = $('typeInput').value; $('typeInput').value = '';
    handle(v);
  });

  // settings panel
  $('settingsBtn').onclick = () => $('panel').classList.remove('hidden');
  $('closePanel').onclick = () => $('panel').classList.add('hidden');
  $('panel').addEventListener('click', (e) => { if (e.target.id === 'panel') $('panel').classList.add('hidden'); });
  const bindRange = (id, key, out) => {
    $(id).value = S[key]; $(out).textContent = (+S[key]).toFixed(2);
    $(id).oninput = (e) => { S[key] = +e.target.value; store.set(key, S[key]); $(out).textContent = S[key].toFixed(2); };
  };
  bindRange('pitch', 'pitch', 'pitchVal');
  bindRange('rate', 'rate', 'rateVal');
  $('voiceSel').onchange = (e) => { S.voice = e.target.value; store.set('voice', S.voice); };
  $('testVoice').onclick = () => speak(`${greeting()}, ${callMe()}. All systems are online and I'm at your service.`);
  const bindText = (id, key, after) => { $(id).value = S[key]; $(id).onchange = (e) => { S[key] = e.target.value.trim(); store.set(key, S[key]); after && after(); }; };
  bindText('nameInput', 'name');
  bindText('ownerInput', 'owner');
  $('enrollBtn').onclick = enroll;
  if (Voice.profile) $('enrollBtn').textContent = 'Re-teach my voice';
  $('forgetVoice').onclick = () => { Voice.profile = null; localStorage.removeItem('jarvis.voiceprint'); $('enrollStatus').textContent = 'Voice profile deleted.'; $('enrollBtn').textContent = 'Teach Jarvis my voice'; };
  bindText('cityInput', 'city');
  bindText('keyInput', 'key', () => { model = 'gemini-2.5-flash'; store.set('model', model); });
  $('clearChat').onclick = () => { history = []; store.set('history', history); renderHistory(); $('panel').classList.add('hidden'); };

  /* ---------- arc reactor orb ---------- */
  const cv = $('orb'), cx = cv.getContext('2d');
  let pulse = 0, level = 0, t0 = performance.now();
  function draw(now) {
    const t = (now - t0) / 1000;
    const W = cv.width, R = W / 2;
    const listening = body.classList.contains('listening');
    const speaking = body.classList.contains('speaking');
    const thinking = body.classList.contains('thinking');
    const target = speaking ? 0.55 + 0.45 * Math.abs(Math.sin(t * 9) * Math.sin(t * 3.7)) + pulse * 0.4
      : listening ? (Voice.stream ? 0.3 + Voice.level * 0.9 : 0.45 + 0.35 * Math.abs(Math.sin(t * 6)))
      : thinking ? 0.35 + 0.2 * Math.sin(t * 4) : 0.18 + 0.06 * Math.sin(t * 1.6);
    level += (target - level) * 0.15; pulse *= 0.9;
    cx.clearRect(0, 0, W, W);

    // glow
    const g = cx.createRadialGradient(R, R, 10, R, R, R * 0.95);
    g.addColorStop(0, `rgba(190,250,255,${0.9})`);
    g.addColorStop(0.18, `rgba(51,225,255,${0.55 + level * 0.4})`);
    g.addColorStop(0.45, `rgba(10,120,170,${0.18 + level * 0.25})`);
    g.addColorStop(1, 'rgba(3,7,13,0)');
    cx.fillStyle = g; cx.beginPath(); cx.arc(R, R, R * 0.95, 0, Math.PI * 2); cx.fill();

    // wave ring
    cx.save(); cx.translate(R, R);
    const base = R * 0.48, bars = 96;
    for (let i = 0; i < bars; i++) {
      const a = (i / bars) * Math.PI * 2;
      const n = Math.sin(a * 6 + t * 3) * 0.5 + Math.sin(a * 11 - t * 5) * 0.5;
      const len = 6 + level * 38 * (0.6 + 0.4 * n);
      cx.strokeStyle = `rgba(51,225,255,${0.35 + level * 0.6})`;
      cx.lineWidth = 3;
      cx.beginPath();
      cx.moveTo(Math.cos(a) * base, Math.sin(a) * base);
      cx.lineTo(Math.cos(a) * (base + len), Math.sin(a) * (base + len));
      cx.stroke();
    }
    // segmented reactor rings
    const seg = (r, count, w, spin, alpha) => {
      for (let i = 0; i < count; i++) {
        const a = (i / count) * Math.PI * 2 + t * spin;
        cx.strokeStyle = `rgba(120,240,255,${alpha})`; cx.lineWidth = w;
        cx.beginPath(); cx.arc(0, 0, r, a, a + (Math.PI * 2 / count) * 0.62); cx.stroke();
      }
    };
    seg(R * 0.36, 10, 6, 0.6, 0.85);
    seg(R * 0.27, 3, 3, -1.2 - level * 2, 0.7);
    seg(R * 0.75, 24, 2, -0.15, 0.4);
    // core
    cx.fillStyle = `rgba(230,255,255,${0.85 + level * 0.15})`;
    cx.shadowColor = '#33e1ff'; cx.shadowBlur = 30 + level * 40;
    cx.beginPath(); cx.arc(0, 0, R * (0.12 + level * 0.05), 0, Math.PI * 2); cx.fill();
    cx.restore();
    requestAnimationFrame(draw);
  }
  requestAnimationFrame(draw);

  /* ---------- start ---------- */
  renderHistory();
  setState();
  if (!history.length) {
    addMsg('jarvis', `${greeting()}, ${callMe()}. J.A.R.V.I.S. online. Hold the button or press Space to talk, or turn on "Always listen" and say "Hello Jarvis". Teach me your voice in settings so I know it's you.`);
  }
  if (S.wake) {
    // Browsers need a click before the mic and voice can start.
    const kick = () => { startWake(); document.removeEventListener('pointerdown', kick); };
    document.addEventListener('pointerdown', kick);
    $('state').textContent = 'Click anywhere to wake me';
  }
})();

/* filtro_voz.js v2.2 (15-12-2026: el cartel y el panel suben a 80 px para no tapar el botón "Autorizar operación"; v2.1 14-12-2026: &admin=1 manda la conversación a la pantalla de administrador local; v2.0 11-12-2026, umbrales 0,40 / corto 0,25 como el proxy; v1.1 11-12-2026; v1 10-12-2026) · Demo Belltech Banca & Seguros
   Filtro de voz para Click to Call, gratis y dentro del navegador.
   Se carga ANTES de webRTCWidget.js. Intercepta getUserMedia({audio}) (sin video) y le entrega al widget
   el micrófono procesado:
     1) Chrome al máximo: echoCancellation, noiseSuppression, autoGainControl y voiceIsolation (si existe).
     2) Compuerta de voz cercana: pasa a Cognigy solo el audio que es voz (Silero VAD) Y suena bastante más
        fuerte que el ruido de la sala (tele lejos, otras personas, máquinas). Mide el ruido de la sala sola.
     3) Aviso en pantalla si el ruido de fondo es alto.
     4) v2.0 – SOLO CON ?filtro=voz: reconoce la voz de la persona (modelo ECAPA, ecapa_q8.onnx en el mismo sitio)
        y deja pasar solo esa voz. La primera vez pide grabar 20 s de voz (queda guardado en este navegador).
        El audio sale con una demora (?espera=, por defecto 1200 ms) para decidir antes de dejarlo pasar.
        Sin ?filtro=voz el filtro funciona EXACTAMENTE igual que la v1.1.
     5) v2.1 – SOLO CON ?filtro=voz&admin=1: manda cada tramo de voz (tuyo, del fondo y la voz de la asistente) al servidor
        local del proxy (http://127.0.0.1:8787, solo esa dirección) para verlo escrito en http://127.0.0.1:8787/admin.
        Sin &admin=1 no se manda nada a ningún lado.
   Interruptor en la dirección: ?filtro=off · ?filtro=on · ?filtro=debug (se recuerdan en el navegador)
                                ?filtro=voz (solo en esta pestaña; con &espera=ms, &umbral=0.40, &umbralcorto=0.25, &inicio=pasa)
   Si algo falla, devuelve el micrófono normal (o el filtro v1.1): la llamada nunca se corta por el filtro. */
(function () {
  'use strict';
  var SCRIPT_URL = (document.currentScript && document.currentScript.src) || location.href;
  var CFG = {
    ORT_JS: 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/ort.wasm.min.js',
    ORT_WASM: 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/',
    MODELO: 'silero_vad_16k_op15.onnx',   // Silero VAD (MIT), servido desde el mismo sitio (raíz del repo)
    VAD_CTX: 64,          // muestras de contexto que pide el modelo (Silero 5.1+)
    AGC: false,           // control automático de volumen de Chrome: apagado, porque sube la tele cuando el cliente calla y confunde a la compuerta
    VAD_UMBRAL: 0.5,      // probabilidad de voz para abrir
    MARGEN_DB: 10,        // v1.1 (antes 6): la voz cercana tiene que estar X dB por encima del nivel alto del fondo (tele, otras voces)
    PERCENTIL: 90,        // "nivel alto del fondo" = percentil 90 del nivel cuando la compuerta está cerrada
    VENTANA_S: 4,         // segundos de historia del fondo
    MAX_ABIERTA_S: 8,     // si queda abierta más de esto, el fondo se sigue midiendo igual (evita que se trabe abierta)
    MIN_DB: -55,          // nada por debajo de esto se considera voz cercana
    RETARDO_MS: 100,      // demora del audio para decidir antes de dejarlo pasar (no se come el comienzo de las palabras)
    SOSTEN_MS: 400,       // la compuerta queda abierta este tiempo después de la última voz cercana
    CERRADO: 0,           // v1.1 (antes 0.03 = -30 dB): con la compuerta cerrada no pasa nada; la tele bajada igual disparaba el barge-in
    RUIDO_ALTO_DB: -32,   // nivel alto del fondo por encima de esto durante 3 s = aviso en pantalla
    // ---- v2.0: reconocimiento de la voz (solo ?filtro=voz) ----
    VOZ: false,
    ECAPA: 'ecapa_q8.onnx',   // modelo de huella de voz (SpeechBrain ECAPA, comprimido 21,6 MB), junto a este archivo
    ESPERA_MS: 1200,      // demora del audio en modo voz: tiempo para reconocer la voz antes de dejarla pasar
    VOZ_MIN_S: 0.8,       // segundos de voz necesarios para la primera decisión
    VOZ_VENTANA_S: 1.6,   // segundos de voz que se analizan cada vez
    VOZ_CADA_S: 0.5,      // cada cuánto se vuelve a analizar mientras sigue hablando
    VOZ_RESET_S: 1.2,     // silencio que cierra la frase (la próxima vuelve a "desconocida")
    VOZ_UMBRAL: 0.40,     // umbral con 1,6 s de voz (igual que SPEAKER_THRESHOLD del proxy); null = el que se calcula al grabar el perfil
    VOZ_UMBRAL_CORTO: 0.25, // umbral cuando hay menos de 1,6 s de voz ("sí", "dale"; igual que SPEAKER_THRESHOLD_SHORT del proxy)
    INICIO_PASA: false,   // true (&inicio=pasa): mientras no se sabe de quién es la voz, se deja pasar
    ADMIN: false,         // v2.1: &admin=1 → pantalla de administrador local (solo 127.0.0.1:8787)
    VERSION: 'v2.2'
  };

  // ---------- interruptor ----------
  var modo = 'on';
  try {
    var q = new URLSearchParams(location.search).get('filtro');
    if (q === 'on' || q === 'off' || q === 'debug') { try { localStorage.setItem('filtroVoz', q); } catch (_) {} }
    try { modo = localStorage.getItem('filtroVoz') || 'on'; } catch (_) { modo = q || 'on'; }
    if (q) modo = q;
    // v2.0: el modo voz se recuerda solo en esta pestaña (el link normal sigue igual que siempre)
    if (q === 'voz') { try { sessionStorage.setItem('filtroVozModoVoz', '1'); } catch (_) {} }
    else if (q) { try { sessionStorage.removeItem('filtroVozModoVoz'); } catch (_) {} }
    else { try { if (sessionStorage.getItem('filtroVozModoVoz') === '1') modo = 'voz'; } catch (_) {} }
    if (modo !== 'on' && modo !== 'off' && modo !== 'debug' && modo !== 'voz') modo = 'on';
  } catch (_) {}
  // ajustes finos para la prueba: ?margen=4&sosten=500 (se recuerdan en el navegador; ?margen=reset vuelve a los valores de fábrica)
  try {
    var qs = new URLSearchParams(location.search), aj = {};
    try { aj = JSON.parse(localStorage.getItem('filtroVozAjustes') || '{}'); } catch (_) {}
    if (qs.get('margen') === 'reset') aj = {};
    else {
      if (qs.get('margen') !== null && !isNaN(+qs.get('margen'))) aj.MARGEN_DB = +qs.get('margen');
      if (qs.get('agc') === '1' || qs.get('agc') === '0') aj.AGC = qs.get('agc') === '1';
      if (qs.get('cerrado') !== null && !isNaN(+qs.get('cerrado'))) aj.CERRADO = Math.min(1, Math.max(0, +qs.get('cerrado')));
      if (qs.get('sosten') !== null && !isNaN(+qs.get('sosten'))) aj.SOSTEN_MS = +qs.get('sosten');
    }
    try { localStorage.setItem('filtroVozAjustes', JSON.stringify(aj)); } catch (_) {}
    Object.keys(aj).forEach(function (k) { if (k in CFG) CFG[k] = aj[k]; });
  } catch (_) {}
  // v2.0: ajustes del modo voz (solo esta pestaña): &espera=1200&umbral=0.30&inicio=pasa|corta
  if (modo === 'voz') {
    CFG.VOZ = true;
    try {
      var qv = new URLSearchParams(location.search), av = {};
      try { av = JSON.parse(sessionStorage.getItem('filtroVozAjustesVoz') || '{}'); } catch (_) {}
      if (qv.get('espera') !== null && !isNaN(+qv.get('espera'))) av.ESPERA_MS = Math.min(3000, Math.max(100, +qv.get('espera')));
      if (qv.get('umbral') !== null && !isNaN(+qv.get('umbral'))) av.VOZ_UMBRAL = +qv.get('umbral');
      if (qv.get('umbral') === 'auto') av.VOZ_UMBRAL = null;
      if (qv.get('umbralcorto') !== null && !isNaN(+qv.get('umbralcorto'))) av.VOZ_UMBRAL_CORTO = +qv.get('umbralcorto');
      if (qv.get('inicio') === 'pasa' || qv.get('inicio') === 'corta') av.INICIO_PASA = qv.get('inicio') === 'pasa';
      if (qv.get('admin') === '1' || qv.get('admin') === '0') av.ADMIN = qv.get('admin') === '1';
      try { sessionStorage.setItem('filtroVozAjustesVoz', JSON.stringify(av)); } catch (_) {}
      Object.keys(av).forEach(function (k) { if (k in CFG) CFG[k] = av[k]; });
    } catch (_) {}
  }
  var estado = { modo: modo, vad: 'sin cargar', llamada: false, env: null, piso: null, abierta: false, prob: 0, ruidoAlto: false, error: null,
                 voz: CFG.VOZ ? 'sin cargar' : null, sim: null, spk: -1, admin: (CFG.VOZ && CFG.ADMIN) ? 'esperando' : null };
  window.filtroVoz = { cfg: CFG, estado: estado };
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return;

  // ---------- Silero VAD (se precarga sin molestar; si no carga, la compuerta funciona solo por volumen) ----------
  var vadPromesa = null;
  function cargarScript(src) {
    return new Promise(function (ok, ko) { var s = document.createElement('script'); s.src = src; s.async = true; s.onload = ok; s.onerror = function () { ko(new Error('no cargó ' + src)); }; document.head.appendChild(s); });
  }
  function cargarVad() {
    if (vadPromesa) return vadPromesa;
    estado.vad = 'cargando';
    vadPromesa = (window.ort ? Promise.resolve() : cargarScript(CFG.ORT_JS)).then(function () {
      window.ort.env.wasm.wasmPaths = CFG.ORT_WASM;
      window.ort.env.wasm.numThreads = 1;
      return window.ort.InferenceSession.create(CFG.MODELO);
    }).then(function (s) { estado.vad = 'ok'; return s; })
      .catch(function (e) { estado.vad = 'sin VAD (' + (e && e.message || e) + ')'; return null; });
    return vadPromesa;
  }
  if (modo !== 'off') {
    var pre = function () { cargarVad(); if (CFG.VOZ) cargarMotorVoz(); };
    if ('requestIdleCallback' in window) requestIdleCallback(pre, { timeout: 4000 }); else setTimeout(pre, 2000);
  }

  // ---------- v2.0: motor de huella de voz (ECAPA en un Worker, para no trabar la página) ----------
  var PERFIL_KEY = 'filtroVozPerfil';
  function leerPerfil() {
    try { var p = JSON.parse(localStorage.getItem(PERFIL_KEY) || 'null'); if (p && p.emb && p.emb.length === 192) return p; } catch (_) {}
    return null;
  }
  var motorPromesa = null;
  function cargarMotorVoz() {
    if (motorPromesa) return motorPromesa;
    estado.voz = 'cargando modelo';
    var WORKER = [
      "importScripts(" + JSON.stringify(CFG.ORT_JS) + ");",
      "ort.env.wasm.wasmPaths=" + JSON.stringify(CFG.ORT_WASM) + ";ort.env.wasm.numThreads=1;",
      "let s=null;",
      "onmessage=async e=>{const d=e.data;",
      " if(d.modelo){try{s=await ort.InferenceSession.create(d.modelo,{executionProviders:['wasm']});postMessage({listo:true});}catch(err){postMessage({error:String(err&&err.message||err)});}return;}",
      " if(d.wav){try{const r=await s.run({wav:new ort.Tensor('float32',d.wav,[1,d.wav.length])});postMessage({id:d.id,emb:r.emb.data});}catch(err){postMessage({id:d.id,error:String(err&&err.message||err)});}}};"
    ].join('\n');
    motorPromesa = fetch(new URL(CFG.ECAPA, SCRIPT_URL).href).then(function (r) {
      if (!r.ok) throw new Error('modelo de voz HTTP ' + r.status);
      return r.arrayBuffer();
    }).then(function (buf) {
      return new Promise(function (ok, ko) {
        var w = new Worker(URL.createObjectURL(new Blob([WORKER], { type: 'application/javascript' })));
        var pend = {}, sig = 1;
        w.onmessage = function (e) {
          var d = e.data;
          if (d.listo) { estado.voz = 'ok'; ok({ calc: calc }); return; }
          if (d.id === undefined) { ko(new Error(d.error || 'motor de voz')); return; }
          var cb = pend[d.id]; delete pend[d.id]; if (!cb) return;
          if (d.error) cb.ko(new Error(d.error)); else cb.ok(normalizar(d.emb));
        };
        w.onerror = function (e) { ko(new Error(e.message || 'worker')); };
        function calc(wav) { return new Promise(function (a, b) { var id = sig++; pend[id] = { ok: a, ko: b }; w.postMessage({ id: id, wav: wav }); }); }
        w.postMessage({ modelo: new Uint8Array(buf) }, [buf]);
      });
    }).catch(function (e) { estado.voz = 'error (' + (e && e.message || e) + ')'; motorPromesa = null; throw e; });
    return motorPromesa;
  }
  function normalizar(v) { var n = 0, i; for (i = 0; i < v.length; i++) n += v[i] * v[i]; n = Math.sqrt(n) || 1; var o = new Float32Array(v.length); for (i = 0; i < v.length; i++) o[i] = v[i] / n; return o; }
  function coseno(a, b) { var s = 0; for (var i = 0; i < a.length; i++) s += a[i] * b[i]; return s; }

  // ---------- v2.1: pantalla de administrador (solo ?filtro=voz&admin=1) ----------
  // Manda tramos de audio (16 kHz) con su etiqueta al servidor local del proxy, que los pasa a texto y los muestra en /admin.
  // Destino fijo: la PC de quien usa la demo (127.0.0.1:8787). No se puede cambiar desde el link.
  var ADMIN_URL = 'http://127.0.0.1:8787';
  var admin = null;
  if (CFG.VOZ && CFG.ADMIN) {
    admin = (function () {
      var sesion = Math.random().toString(36).slice(2, 10);
      function b64(i16) {
        var u8 = new Uint8Array(i16.buffer, i16.byteOffset, i16.byteLength), s = '', i;
        for (i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
        return btoa(s);
      }
      function post(obj) {
        obj.sesion = sesion;
        var op = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(obj), mode: 'cors' };
        try { op.targetAddressSpace = 'loopback'; } catch (_) {}
        return fetch(ADMIN_URL + '/admin/tramo', op).then(function (r) { estado.admin = r.ok ? 'ok' : 'HTTP ' + r.status; })
          .catch(function () { estado.admin = 'sin conexión (¿python server.py?)'; });
      }
      function unir(partes) { var n = 0, o = 0; partes.forEach(function (p) { n += p.length; }); var x = new Float32Array(n); partes.forEach(function (p) { x.set(p, o); o += p.length; }); return x; }
      return {
        evento: function (texto) { post({ tipo: 'evento', texto: texto, t: Date.now() }); },
        tramo: function (tipo, partes, extra) {
          var x = unir(partes); if (x.length < 16000 * 0.35) return;
          var pcm = new Int16Array(x.length); for (var i = 0; i < x.length; i++) pcm[i] = Math.max(-1, Math.min(1, x[i])) * 32767;
          post(Object.assign({ tipo: tipo, pcm16: b64(pcm), sr: 16000, dur: +(x.length / 16000).toFixed(2) }, extra || {}));
        }
      };
    })();
    // La voz de la asistente llega por la llamada (WebRTC): se escucha esa pista para mostrarla escrita.
    if (window.RTCPeerConnection) {
      var PCo = window.RTCPeerConnection;
      var PCn = function (a, b) {
        var pc = new PCo(a, b);
        try { pc.addEventListener('track', function (e) { if (e.track && e.track.kind === 'audio') adminRemota(e.track); }); } catch (_) {}
        return pc;
      };
      PCn.prototype = PCo.prototype;
      try { Object.setPrototypeOf(PCn, PCo); } catch (_) {}
      window.RTCPeerConnection = PCn;
    }
  }
  var remotasVistas = [];
  function adminRemota(track) {
    if (!admin || remotasVistas.indexOf(track.id) >= 0) return;
    remotasVistas.push(track.id);
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext, ctx = new Ctx();
      var url = URL.createObjectURL(new Blob([REC], { type: 'application/javascript' }));
      ctx.audioWorklet.addModule(url).then(function () {
        if (ctx.state === 'suspended') ctx.resume().catch(function () {});
        var src = ctx.createMediaStreamSource(new MediaStream([track])), nodo = new AudioWorkletNode(ctx, 'filtro-voz-rec');
        var mudo = ctx.createGain(); mudo.gain.value = 0; src.connect(nodo); nodo.connect(mudo); mudo.connect(ctx.destination);
        var partes = [], t0 = 0, sil = 0, habla = false;
        function fin() { if (partes.length) admin.tramo('asistente', partes, { t: t0 }); partes = []; habla = false; sil = 0; }
        nodo.port.onmessage = function (e) {
          var x = e.data, en = 0; for (var i = 0; i < x.length; i++) en += x[i] * x[i];
          var db = 10 * Math.log10(en / x.length + 1e-12);
          if (db > -50) { if (!habla) { habla = true; t0 = Date.now() - 100; } sil = 0; partes.push(x); }
          else if (habla) { partes.push(x); sil += 0.1; if (sil >= 0.9) fin(); }
          if (habla && partes.length >= 120) { fin(); }
        };
        track.addEventListener('ended', function () { fin(); try { ctx.close(); } catch (_) {} });
      }).catch(function () {});
    } catch (_) {}
  }

  // ---------- procesador de audio (AudioWorklet) ----------
  // v2.0: en modo voz (c.VOZ) el audio sale con demora ESPERA_MS, la decisión de la compuerta viaja con el audio
  //       y además se exige que la voz sea la del perfil (this.spk: 1 = tuya, 0 = otra, -1 = todavía no se sabe).
  //       El paso a 16 kHz promedia las muestras (mismo método que al grabar el perfil). Sin c.VOZ no cambia nada.
  var WORKLET = [
    "class FiltroVoz extends AudioWorkletProcessor{",
    " constructor(o){super();const c=o.processorOptions.cfg;this.c=c;this.sr=sampleRate;",
    "  this.dl=Math.round(this.sr*(c.VOZ?c.ESPERA_MS:c.RETARDO_MS)/1000);this.buf=new Float32Array(this.dl+256);this.w=0;",
    "  this.env=-90;this.hist=[];this.maxH=Math.round(c.VENTANA_S*this.sr/(4*128));this.umbral=0;this.nb=0;",
    "  this.g=1;this.hasta=0;this.t=0;this.prob=0;this.vadOk=false;this.ultVad=0;this.abiertaDesde=-1;",
    "  this.aA=1-Math.exp(-1/(0.005*this.sr));this.aR=1-Math.exp(-1/(0.060*this.sr));",
    "  this.paso=this.sr/16000;this.fase=0;this.f16=new Float32Array(512);this.n16=0;this.stat=0;",
    "  this.spk=-1;this.acc=0;this.cnt=0;this.dlB=Math.max(1,Math.round(this.dl/128));this.cr=new Uint8Array(this.dlB+8);this.bi=0;",
    "  this.port.onmessage=e=>{const d=e.data;if(d.prob!==undefined){this.prob=d.prob;this.vadOk=true;this.ultVad=this.t;}if(d.vadOff)this.vadOk=false;if(d.spk!==undefined)this.spk=d.spk;};}",
    " process(ins,outs){const x=ins[0]&&ins[0][0];const y=outs[0][0];if(!y)return true;const n=y.length;",
    "  if(!x){y.fill(0);this.t+=n;return true;}",
    "  let e=0;for(let i=0;i<n;i++)e+=x[i]*x[i];const db=10*Math.log10(e/n+1e-12);",
    "  this.env+=(db-this.env)*(db>this.env?0.5:0.12);",
    "  const c=this.c,calent=this.t<0.8*this.sr,listo=!calent&&this.hist.length>=100;this.nb++;",
    "  if(listo&&this.nb%8===0){const s=this.hist.slice().sort((p,q)=>p-q);this.fondo=s[Math.floor((s.length-1)*c.PERCENTIL/100)];this.umbral=this.fondo+c.MARGEN_DB;}",
    "  const vadVivo=this.vadOk&&(this.t-this.ultVad)<this.sr*0.5;",
    "  const voz=vadVivo?this.prob>=c.VAD_UMBRAL:true;",
    "  if(listo&&this.env>this.umbral&&this.env>c.MIN_DB&&voz)this.hasta=this.t+c.SOSTEN_MS/1000*this.sr;",
    "  const abierta=!listo||this.t<this.hasta;",
    "  if(abierta&&this.abiertaDesde<0)this.abiertaDesde=this.t;if(!abierta)this.abiertaDesde=-1;",
    "  const fuga=this.abiertaDesde>=0&&(this.t-this.abiertaDesde)>c.MAX_ABIERTA_S*this.sr;",
    "  if(!calent&&this.nb%4===0&&(!listo||(!abierta&&this.env<=this.umbral)||fuga)){this.hist.push(this.env);if(this.hist.length>this.maxH)this.hist.shift();}",
    "  let obj;",
    "  if(c.VOZ){const L2=this.cr.length;this.cr[this.bi%L2]=(abierta&&listo)?1:0;let k=this.bi-this.dlB;const candD=k<0?0:this.cr[k%L2];this.bi++;",
    "   const permite=this.spk===1||(this.spk===-1&&c.INICIO_PASA);obj=(candD&&permite)?1:c.CERRADO;}",
    "  else obj=abierta?1:c.CERRADO;",
    "  const L=this.buf.length;",
    "  for(let i=0;i<n;i++){this.buf[this.w]=x[i];let r=this.w-this.dl;if(r<0)r+=L;const co=obj>this.g?this.aA:this.aR;this.g+=(obj-this.g)*co;y[i]=this.buf[r]*this.g;this.w=(this.w+1)%L;",
    "   if(c.VOZ){this.acc+=x[i];this.cnt++;}",
    "   this.fase+=1;if(this.fase>=this.paso){this.fase-=this.paso;this.f16[this.n16++]=c.VOZ?this.acc/this.cnt:x[i];this.acc=0;this.cnt=0;if(this.n16===512){this.port.postMessage({frame:this.f16.slice(0),cand:abierta&&listo});this.n16=0;}}}",
    "  this.t+=n;this.stat+=n;if(this.stat>=this.sr*0.2){this.stat=0;this.port.postMessage({env:this.env,piso:listo?this.fondo:null,abierta:abierta,prob:this.prob,vad:vadVivo,spk:this.spk});}",
    "  return true;}}",
    "registerProcessor('filtro-voz',FiltroVoz);"
  ].join('\n');

  // ---------- UI mínima ----------
  var ui = null, uiTxt = null, uiDbg = null, uiSpk = null;
  function uiCrear() {
    if (ui || !document.body) return;
    ui = document.createElement('div');
    ui.id = 'filtroVozUi';
    ui.style.cssText = 'position:fixed;left:16px;bottom:80px;z-index:2147483646;max-width:min(360px,calc(100vw - 32px));font:13px/1.35 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#0f2340;color:#fff;border-radius:10px;padding:8px 12px;box-shadow:0 4px 16px rgba(0,0,0,.25);pointer-events:none';
    uiTxt = document.createElement('div'); ui.appendChild(uiTxt);
    if (CFG.VOZ) { uiSpk = document.createElement('div'); uiSpk.style.cssText = 'font-weight:700;font-size:15px;margin-top:4px'; ui.appendChild(uiSpk); }
    if (modo === 'debug' || modo === 'voz') { uiDbg = document.createElement('div'); uiDbg.style.cssText = 'font:11px/1.3 ui-monospace,Consolas,monospace;opacity:.85;margin-top:4px'; ui.appendChild(uiDbg); }
    document.body.appendChild(ui);
  }
  function uiPintar() {
    if (!estado.llamada) { if (ui) ui.style.display = 'none'; return; }
    uiCrear(); if (!ui) return; ui.style.display = '';
    if (estado.ruidoAlto) { ui.style.background = '#8a4b00'; uiTxt.textContent = 'Hay mucho ruido de fondo. Hablá cerca del micrófono o, si podés, buscá un lugar más tranquilo.'; }
    else { ui.style.background = '#0f2340'; uiTxt.textContent = CFG.VOZ ? (perfilLlamada ? 'Filtro de voz: solo pasa tu voz' : 'Filtro de voz (sin perfil de voz: ' + (estado.voz === 'ok' ? 'grabalo antes de llamar' : estado.voz) + ')') : ('Filtro de voz activo' + (estado.vad === 'ok' ? '' : ' (solo por volumen)')); }
    if (uiSpk) {
      if (!perfilLlamada) uiSpk.textContent = '';
      else if (estado.spk === 1) { uiSpk.textContent = '✓ Tu voz' + (estado.sim !== null ? ' (' + estado.sim.toFixed(2) + ')' : ''); uiSpk.style.color = '#7CF29A'; }
      else if (estado.spk === 0) { uiSpk.textContent = '✗ Otra voz: no pasa' + (estado.sim !== null ? ' (' + estado.sim.toFixed(2) + ')' : ''); uiSpk.style.color = '#FF8A80'; }
      else { uiSpk.textContent = 'Escuchando…'; uiSpk.style.color = '#cfd8e3'; }
    }
    if (uiDbg) uiDbg.textContent = 'nivel ' + fmt(estado.env) + ' dB · sala ' + fmt(estado.piso) + ' dB · voz ' + (estado.prob || 0).toFixed(2) + ' · ' + (estado.abierta ? 'ABIERTA' : 'cerrada') + ' · VAD ' + estado.vad + ' · margen ' + CFG.MARGEN_DB + ' · cerrado ' + CFG.CERRADO +
      (CFG.VOZ ? ' · huella ' + estado.voz + ' · umbral ' + (umbralLlamada === null ? '–' : umbralLlamada.toFixed(2) + ' / corto ' + CFG.VOZ_UMBRAL_CORTO.toFixed(2)) + ' · espera ' + CFG.ESPERA_MS + ' ms' + (CFG.INICIO_PASA ? ' · inicio pasa' : '') + (admin ? ' · admin ' + estado.admin : '') : '') + ' · ' + CFG.VERSION;
  }
  function fmt(v) { return v === null || v === undefined ? '–' : Math.round(v); }
  var perfilLlamada = null, umbralLlamada = null;

  // ---------- intercepción del micrófono ----------
  var original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  function restricciones(base) { return Object.assign({}, base || {}, { echoCancellation: true, noiseSuppression: true, autoGainControl: CFG.AGC, voiceIsolation: true, channelCount: 1 }); }
  navigator.mediaDevices.getUserMedia = function (c) {
    if (modo === 'off' || !c || !c.audio || c.video) return original(c);
    var base = (c.audio && typeof c.audio === 'object') ? c.audio : {};
    var aud = restricciones(base);
    return original({ audio: aud, video: false }).catch(function () { return original(c); }).then(function (crudo) {
      return procesar(crudo).catch(function (e) { estado.error = String(e && e.message || e); console.warn('[filtro_voz] sin filtro:', e); return crudo; });
    });
  };

  function procesar(crudo) {
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx || !window.AudioWorkletNode) return Promise.reject(new Error('sin AudioWorklet'));
    // v2.0: sin perfil o sin modelo, el modo voz funciona como la v1.1 (no se agrega la demora)
    var cfgLlamada = CFG;
    perfilLlamada = null; umbralLlamada = null;
    if (CFG.VOZ) {
      var p = leerPerfil();
      if (p && estado.voz === 'ok') { perfilLlamada = new Float32Array(p.emb); umbralLlamada = CFG.VOZ_UMBRAL !== null ? CFG.VOZ_UMBRAL : p.umbral; }
      else cfgLlamada = Object.assign({}, CFG, { VOZ: false });
    }
    var ctx = new Ctx({ latencyHint: 'interactive' });
    var url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
    return ctx.audioWorklet.addModule(url).then(function () {
      URL.revokeObjectURL(url);
      if (ctx.state === 'suspended') ctx.resume().catch(function () {});
      var src = ctx.createMediaStreamSource(crudo);
      var nodo = new AudioWorkletNode(ctx, 'filtro-voz', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], processorOptions: { cfg: cfgLlamada } });
      var dest = ctx.createMediaStreamDestination();
      src.connect(nodo); nodo.connect(dest);
      var salida = dest.stream, pista = salida.getAudioTracks()[0];
      var terminado = false, altoDesde = 0;
      function cerrar() {
        if (terminado) return; terminado = true;
        crudo.getTracks().forEach(function (t) { try { t.stop(); } catch (_) {} });
        try { nodo.port.close(); } catch (_) {}
        ctx.close().catch(function () {});
        estado.llamada = false; estado.ruidoAlto = false; uiPintar(); perfilPintar();
        if (admin && perfilLlamada) { try { adminFlush(); } catch (_) {} admin.evento('Llamada terminada'); }
      }
      var stopOrig = pista.stop.bind(pista);
      pista.stop = function () { stopOrig(); cerrar(); };
      crudo.getAudioTracks().forEach(function (t) { t.addEventListener('ended', cerrar); });
      // VAD: el worklet manda cuadros de 512 muestras a 16 kHz; respondemos la probabilidad de voz
      var ses = null, estadoT = null, srT = null, ctxPrev = new Float32Array(CFG.VAD_CTX), ocupado = false;
      cargarVad().then(function (s) {
        if (!s || terminado) return;
        ses = s; estadoT = new window.ort.Tensor('float32', new Float32Array(256), [2, 1, 128]);
        srT = new window.ort.Tensor('int64', [BigInt(16000)]);
      });
      // v2.0: reconocimiento de la voz sobre los cuadros que pasan la compuerta de volumen/VAD
      var vozCuadros = [], vozNuevas = 0, vozSilencio = 0, vozOcupado = false, motor = null;
      var VMAX = Math.round(CFG.VOZ_VENTANA_S * 16000 / 512), VMIN = Math.round(CFG.VOZ_MIN_S * 16000), VCADA = Math.round(CFG.VOZ_CADA_S * 16000);
      if (perfilLlamada) cargarMotorVoz().then(function (m) { motor = m; }).catch(function () {});
      function fijarSpk(v) { if (estado.spk !== v) { estado.spk = v; try { nodo.port.postMessage({ spk: v }); } catch (_) {} } adminDecision(v); }
      // v2.1: tramos para la pantalla de administrador (tuyo / otra voz / voz baja descartada por volumen)
      var aTr = null, aBajo = null, aBajoSil = 0;
      function adminFlush() {
        if (!admin || !aTr) { aTr = null; return; }
        var lab = aTr.lab, tipo = lab === 1 ? 'vos' : 'fondo';
        admin.tramo(tipo, aTr.f, { t: aTr.t, sim: aTr.sim === null ? null : +aTr.sim.toFixed(2), motivo: lab === 1 ? '' : (lab === 0 ? 'otra voz' : 'muy corta para reconocerla') });
        aTr = null;
      }
      function adminDecision(v) {
        if (!admin || !aTr || v === -1) return;
        if (aTr.lab !== -1 && aTr.lab !== v) { var t = Date.now(); adminFlush(); aTr = { t: t, f: [], lab: v, sim: estado.sim }; }
        else { aTr.lab = v; aTr.sim = estado.sim; }
      }
      function adminCuadro(d) {
        if (!admin) return;
        if (d.cand) {
          if (!aTr) aTr = { t: Date.now() - 32, f: [], lab: -1, sim: null };
          aTr.f.push(d.frame); if (aTr.lab !== -1) aTr.sim = estado.sim;
          if (aTr.f.length >= 300) { var lab = aTr.lab, sim = aTr.sim; adminFlush(); aTr = { t: Date.now(), f: [], lab: lab, sim: sim }; }
        } else if (estado.prob >= 0.6) {
          if (!aBajo) aBajo = { t: Date.now() - 32, f: [] };
          aBajo.f.push(d.frame); aBajoSil = 0;
          if (aBajo.f.length >= 250) { admin.tramo('fondo', aBajo.f, { t: aBajo.t, sim: null, motivo: 'volumen bajo (no llega al filtro de voz)' }); aBajo = null; }
        } else if (aBajo) {
          aBajoSil += 512; aBajo.f.push(d.frame);
          if (aBajoSil >= 16000) { admin.tramo('fondo', aBajo.f, { t: aBajo.t, sim: null, motivo: 'volumen bajo (no llega al filtro de voz)' }); aBajo = null; aBajoSil = 0; }
        }
      }
      function vozCuadro(d) {
        if (!perfilLlamada) return;
        if (d.cand) { vozCuadros.push(d.frame); if (vozCuadros.length > VMAX) vozCuadros.shift(); vozNuevas += 512; vozSilencio = 0; }
        else { vozSilencio += 512; if (vozSilencio >= CFG.VOZ_RESET_S * 16000 && (vozCuadros.length || estado.spk !== -1)) { vozCuadros = []; vozNuevas = 0; adminFlush(); fijarSpk(-1); estado.sim = null; } }
        var total = vozCuadros.length * 512;
        var primera = estado.spk === -1 && total >= VMIN, otra = estado.spk !== -1 && vozNuevas >= VCADA;
        if (!motor || vozOcupado || !(primera || otra)) return;
        vozOcupado = true; vozNuevas = 0;
        var wav = new Float32Array(total); vozCuadros.forEach(function (f, i) { wav.set(f, i * 512); });
        motor.calc(wav).then(function (emb) {
          vozOcupado = false; if (terminado) return;
          var s = coseno(emb, perfilLlamada); estado.sim = s;
          var u = total < VMAX * 512 ? Math.min(umbralLlamada, CFG.VOZ_UMBRAL_CORTO) : umbralLlamada;   // frase corta: umbral corto
          if (vozCuadros.length) fijarSpk(s >= u ? 1 : 0);
          uiPintar();
        }).catch(function () { vozOcupado = false; });
      }
      nodo.port.onmessage = function (ev) {
        var d = ev.data;
        if (d.frame) {
          vozCuadro(d); if (perfilLlamada) adminCuadro(d);
          if (!ses || ocupado) return;   // si un cuadro llega mientras procesamos el anterior, se saltea (no se acumula demora)
          ocupado = true;
          var fr = new Float32Array(CFG.VAD_CTX + 512); fr.set(ctxPrev, 0); fr.set(d.frame, CFG.VAD_CTX);
          ctxPrev = d.frame.slice(512 - CFG.VAD_CTX);
          ses.run({ input: new window.ort.Tensor('float32', fr, [1, fr.length]), state: estadoT, sr: srT }).then(function (o) {
            estadoT = o.stateN; var p = o.output.data[0]; estado.prob = p; ocupado = false;
            if (!terminado) nodo.port.postMessage({ prob: p });
          }).catch(function (e) { ocupado = false; ses = null; estado.vad = 'error (' + e.message + ')'; try { nodo.port.postMessage({ vadOff: true }); } catch (_) {} });
          return;
        }
        estado.env = d.env; estado.piso = d.piso; estado.abierta = d.abierta;
        if (d.piso > CFG.RUIDO_ALTO_DB) { if (!altoDesde) altoDesde = Date.now(); } else altoDesde = 0;
        estado.ruidoAlto = !!altoDesde && Date.now() - altoDesde > 3000;
        uiPintar();
      };
      estado.spk = -1; estado.sim = null;
      if (admin && perfilLlamada) admin.evento('Llamada iniciada');
      estado.llamada = true; estado.error = null; uiPintar(); perfilPintar();
      return salida;
    });
  }

  // ---------- v2.0: grabar el perfil de voz (solo ?filtro=voz) ----------
  var TEXTO = 'Hola, soy cliente del banco. Quisiera consultar el saldo de mi caja de ahorro y los últimos movimientos de mi tarjeta. ' +
    'También necesito hacer una transferencia a una cuenta de mi familia y pedir la constancia por correo. ' +
    'Si es posible, me gustaría saber qué seguros tienen para el auto y para el hogar, y cuánto cuestan por mes. Muchas gracias por la ayuda.';
  var pan = null;
  function perfilPintar() {
    if (!CFG.VOZ || !document.body) return;
    if (!pan) {
      pan = document.createElement('div'); pan.id = 'filtroVozPerfil';
      pan.style.cssText = 'position:fixed;left:16px;bottom:80px;z-index:2147483645;width:min(380px,calc(100vw - 32px));font:14px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#fff;color:#1d2430;border-radius:12px;padding:12px 14px;box-shadow:0 6px 24px rgba(0,0,0,.28);border-top:4px solid #FF6418';
      document.body.appendChild(pan);
    }
    if (estado.llamada || grabando) { if (!grabando) pan.style.display = 'none'; return; }
    pan.style.display = '';
    var p = leerPerfil();
    pan.innerHTML = '';
    var t = document.createElement('div'); t.style.cssText = 'font-weight:700;margin-bottom:4px'; t.textContent = 'Filtro de voz: solo tu voz';
    var d = document.createElement('div'); d.style.cssText = 'font-size:13px;color:#4a525c;margin-bottom:8px';
    d.textContent = p ? 'Perfil de voz guardado en este navegador (' + new Date(p.fecha).toLocaleString() + '). Ya podés llamar.' : 'Antes de llamar, grabá tu voz (20 segundos). Queda guardada solo en este navegador.';
    var row = document.createElement('div'); row.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap';
    var b = boton(p ? 'Volver a grabar' : 'Grabar mi voz', p ? '#fff' : '#FF6418', p ? '#FF6418' : '#fff'); b.onclick = grabarPerfil;
    var x = boton('Ocultar', '#fff', '#4a525c'); x.onclick = function () { pan.style.display = 'none'; };
    row.appendChild(b); row.appendChild(x);
    pan.appendChild(t); pan.appendChild(d);
    if (estado.voz && estado.voz !== 'ok' && estado.voz !== 'sin cargar') { var m = document.createElement('div'); m.style.cssText = 'font-size:12px;color:#8a4b00;margin-bottom:8px'; m.textContent = 'Modelo de voz: ' + estado.voz; pan.appendChild(m); }
    pan.appendChild(row);
  }
  function boton(txt, bg, fg) { var b = document.createElement('button'); b.type = 'button'; b.textContent = txt; b.style.cssText = 'font:600 14px system-ui,sans-serif;border:1.5px solid ' + (bg === '#fff' ? fg : bg) + ';background:' + bg + ';color:' + fg + ';border-radius:8px;padding:8px 14px;cursor:pointer;min-height:40px'; return b; }
  var grabando = false;
  var REC = [
    "class Rec extends AudioWorkletProcessor{constructor(){super();this.paso=sampleRate/16000;this.fase=0;this.acc=0;this.cnt=0;this.b=new Float32Array(1600);this.n=0;}",
    " process(i){const x=i[0]&&i[0][0];if(!x)return true;for(let k=0;k<x.length;k++){this.acc+=x[k];this.cnt++;this.fase+=1;if(this.fase>=this.paso){this.fase-=this.paso;this.b[this.n++]=this.acc/this.cnt;this.acc=0;this.cnt=0;if(this.n===1600){this.port.postMessage(this.b.slice(0));this.n=0;}}}return true;}}",
    "registerProcessor('filtro-voz-rec',Rec);"
  ].join('\n');
  function grabarPerfil() {
    if (grabando) return; grabando = true;
    pan.innerHTML = '';
    var t = document.createElement('div'); t.style.cssText = 'font-weight:700;margin-bottom:6px'; t.textContent = 'Leé este texto en voz alta, con tu voz normal:';
    var tx = document.createElement('div'); tx.style.cssText = 'font-size:14px;background:#fff6f0;border-radius:8px;padding:8px 10px;margin-bottom:8px'; tx.textContent = TEXTO;
    var st = document.createElement('div'); st.style.cssText = 'font-size:13px;font-weight:600;color:#1d2430'; st.textContent = 'Preparando el micrófono…';
    var bar = document.createElement('div'); bar.style.cssText = 'height:6px;background:#eee;border-radius:3px;margin-top:6px;overflow:hidden'; var bi = document.createElement('i'); bi.style.cssText = 'display:block;height:100%;width:0;background:#FF6418'; bar.appendChild(bi);
    pan.appendChild(t); pan.appendChild(tx); pan.appendChild(st); pan.appendChild(bar); pan.style.display = '';
    var stream = null, ctx = null, partes = [], fin = null;
    var motorP = cargarMotorVoz();
    original({ audio: restricciones({}), video: false }).then(function (s) {
      stream = s; var Ctx = window.AudioContext || window.webkitAudioContext; ctx = new Ctx({ latencyHint: 'interactive' });
      var url = URL.createObjectURL(new Blob([REC], { type: 'application/javascript' }));
      return ctx.audioWorklet.addModule(url).then(function () {
        if (ctx.state === 'suspended') ctx.resume().catch(function () {});
        var src = ctx.createMediaStreamSource(stream), nodo = new AudioWorkletNode(ctx, 'filtro-voz-rec');
        var mudo = ctx.createGain(); mudo.gain.value = 0; src.connect(nodo); nodo.connect(mudo); mudo.connect(ctx.destination);
        var DUR = 20, t0 = Date.now();
        nodo.port.onmessage = function (e) { partes.push(e.data); };
        return new Promise(function (ok) {
          var iv = setInterval(function () {
            var s = (Date.now() - t0) / 1000; bi.style.width = Math.min(100, s / DUR * 100) + '%';
            st.textContent = 'Grabando… ' + Math.max(0, Math.ceil(DUR - s)) + ' s';
            if (s >= DUR) { clearInterval(iv); ok(); }
          }, 200);
        });
      });
    }).then(function () {
      try { stream.getTracks().forEach(function (t) { t.stop(); }); ctx.close(); } catch (_) {}
      st.textContent = 'Analizando tu voz…' + (estado.voz === 'ok' ? '' : ' (cargando el modelo, 21 MB)');
      return motorP;
    }).then(function (motor) {
      // se queda solo con los tramos con voz (por energía) y arma ventanas de 1,6 s
      var tot = partes.reduce(function (a, p) { return a + p.length; }, 0), x = new Float32Array(tot), o = 0;
      partes.forEach(function (p) { x.set(p, o); o += p.length; });
      var F = 480, dbs = [], i;
      for (i = 0; i + F <= x.length; i += F) { var e = 0; for (var k = 0; k < F; k++) e += x[i + k] * x[i + k]; dbs.push(10 * Math.log10(e / F + 1e-12)); }
      var ord = dbs.slice().sort(function (a, b) { return a - b; }), ref = ord[Math.floor(ord.length * 0.95)] || -30;
      var lim = Math.max(-50, ref - 25), voz = [];
      dbs.forEach(function (d, j) { if (d > lim) voz.push(x.subarray(j * F, j * F + F)); });
      var v = new Float32Array(voz.length * F); voz.forEach(function (f, j) { v.set(f, j * F); });
      if (v.length < 8 * 16000) throw new Error('Se detectó poca voz (' + (v.length / 16000).toFixed(1) + ' s). Probá de nuevo hablando un poco más fuerte o más cerca del micrófono.');
      var L = 25600, H = 12800, vent = [];
      for (i = 0; i + L <= v.length; i += H) vent.push(v.slice(i, i + L));
      var embs = [];
      return vent.reduce(function (pr, w) { return pr.then(function () { return motor.calc(w).then(function (e) { embs.push(e); }); }); }, Promise.resolve()).then(function () {
        var m = new Float32Array(192); embs.forEach(function (e) { for (var j = 0; j < 192; j++) m[j] += e[j]; });
        m = normalizar(m);
        var sims = embs.map(function (e) { return coseno(e, m); }).sort(function (a, b) { return a - b; });
        var p10 = sims[Math.floor(sims.length * 0.1)];
        var umbral = Math.min(0.45, Math.max(0.25, p10 - 0.15));
        localStorage.setItem(PERFIL_KEY, JSON.stringify({ emb: Array.from(m), umbral: +umbral.toFixed(3), fecha: Date.now(), ventanas: embs.length, p10: +p10.toFixed(3) }));
        fin = 'Perfil guardado ✓. Ya podés llamar.';
      });
    }).catch(function (e) {
      try { stream && stream.getTracks().forEach(function (t) { t.stop(); }); ctx && ctx.close(); } catch (_) {}
      fin = 'No se pudo grabar el perfil: ' + (e && e.message || e);
    }).then(function () {
      grabando = false; perfilPintar();
      if (fin) { var r = document.createElement('div'); r.style.cssText = 'font-size:13px;margin-top:8px;font-weight:600;color:' + (fin.indexOf('✓') >= 0 ? '#0d6b31' : '#b3261e'); r.textContent = fin; pan.insertBefore(r, pan.lastChild); }
    });
  }
  if (CFG.VOZ) {
    var mostrar = function () { perfilPintar(); };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mostrar); else mostrar();
  }
})();

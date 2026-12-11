/* filtro_voz.js v1.1 (11-12-2026; v1 10-12-2026) · Demo Belltech Banca & Seguros
   Filtro de voz para Click to Call, gratis y dentro del navegador.
   Se carga ANTES de webRTCWidget.js. Intercepta getUserMedia({audio}) (sin video) y le entrega al widget
   el micrófono procesado:
     1) Chrome al máximo: echoCancellation, noiseSuppression, autoGainControl y voiceIsolation (si existe).
     2) Compuerta de voz cercana: pasa a Cognigy solo el audio que es voz (Silero VAD) Y suena bastante más
        fuerte que el ruido de la sala (tele lejos, otras personas, máquinas). Mide el ruido de la sala sola.
     3) Aviso en pantalla si el ruido de fondo es alto.
   Interruptor en la dirección (se recuerda en el navegador): ?filtro=off · ?filtro=on · ?filtro=debug (panel con números).
   Si algo falla, devuelve el micrófono normal: la llamada nunca se corta por el filtro. */
(function () {
  'use strict';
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
    VERSION: 'v1.1'
  };

  // ---------- interruptor ----------
  var modo = 'on';
  try {
    var q = new URLSearchParams(location.search).get('filtro');
    if (q === 'on' || q === 'off' || q === 'debug') { try { localStorage.setItem('filtroVoz', q); } catch (_) {} }
    try { modo = localStorage.getItem('filtroVoz') || 'on'; } catch (_) { modo = q || 'on'; }
    if (q) modo = q;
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
  var estado = { modo: modo, vad: 'sin cargar', llamada: false, env: null, piso: null, abierta: false, prob: 0, ruidoAlto: false, error: null };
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
    var pre = function () { cargarVad(); };
    if ('requestIdleCallback' in window) requestIdleCallback(pre, { timeout: 4000 }); else setTimeout(pre, 2000);
  }

  // ---------- procesador de audio (AudioWorklet) ----------
  var WORKLET = [
    "class FiltroVoz extends AudioWorkletProcessor{",
    " constructor(o){super();const c=o.processorOptions.cfg;this.c=c;this.sr=sampleRate;",
    "  this.dl=Math.round(this.sr*c.RETARDO_MS/1000);this.buf=new Float32Array(this.dl+256);this.w=0;",
    "  this.env=-90;this.hist=[];this.maxH=Math.round(c.VENTANA_S*this.sr/(4*128));this.umbral=0;this.nb=0;",
    "  this.g=1;this.hasta=0;this.t=0;this.prob=0;this.vadOk=false;this.ultVad=0;this.abiertaDesde=-1;",
    "  this.aA=1-Math.exp(-1/(0.005*this.sr));this.aR=1-Math.exp(-1/(0.060*this.sr));",
    "  this.paso=this.sr/16000;this.fase=0;this.f16=new Float32Array(512);this.n16=0;this.stat=0;",
    "  this.port.onmessage=e=>{const d=e.data;if(d.prob!==undefined){this.prob=d.prob;this.vadOk=true;this.ultVad=this.t;}if(d.vadOff)this.vadOk=false;};}",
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
    "  const obj=abierta?1:c.CERRADO;const L=this.buf.length;",
    "  for(let i=0;i<n;i++){this.buf[this.w]=x[i];let r=this.w-this.dl;if(r<0)r+=L;const co=obj>this.g?this.aA:this.aR;this.g+=(obj-this.g)*co;y[i]=this.buf[r]*this.g;this.w=(this.w+1)%L;",
    "   this.fase+=1;if(this.fase>=this.paso){this.fase-=this.paso;this.f16[this.n16++]=x[i];if(this.n16===512){this.port.postMessage({frame:this.f16.slice(0)});this.n16=0;}}}",
    "  this.t+=n;this.stat+=n;if(this.stat>=this.sr*0.2){this.stat=0;this.port.postMessage({env:this.env,piso:listo?this.fondo:null,abierta:abierta,prob:this.prob,vad:vadVivo});}",
    "  return true;}}",
    "registerProcessor('filtro-voz',FiltroVoz);"
  ].join('\n');

  // ---------- UI mínima ----------
  var ui = null, uiTxt = null, uiDbg = null;
  function uiCrear() {
    if (ui || !document.body) return;
    ui = document.createElement('div');
    ui.id = 'filtroVozUi';
    ui.style.cssText = 'position:fixed;left:16px;bottom:16px;z-index:2147483646;max-width:min(360px,calc(100vw - 32px));font:13px/1.35 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#0f2340;color:#fff;border-radius:10px;padding:8px 12px;box-shadow:0 4px 16px rgba(0,0,0,.25);pointer-events:none';
    uiTxt = document.createElement('div'); ui.appendChild(uiTxt);
    if (modo === 'debug') { uiDbg = document.createElement('div'); uiDbg.style.cssText = 'font:11px/1.3 ui-monospace,Consolas,monospace;opacity:.85;margin-top:4px'; ui.appendChild(uiDbg); }
    document.body.appendChild(ui);
  }
  function uiPintar() {
    if (!estado.llamada) { if (ui) ui.style.display = 'none'; return; }
    uiCrear(); if (!ui) return; ui.style.display = '';
    if (estado.ruidoAlto) { ui.style.background = '#8a4b00'; uiTxt.textContent = 'Hay mucho ruido de fondo. Hablá cerca del micrófono o, si podés, buscá un lugar más tranquilo.'; }
    else { ui.style.background = '#0f2340'; uiTxt.textContent = 'Filtro de voz activo' + (estado.vad === 'ok' ? '' : ' (solo por volumen)'); }
    if (uiDbg) uiDbg.textContent = 'nivel ' + fmt(estado.env) + ' dB · sala ' + fmt(estado.piso) + ' dB · voz ' + (estado.prob || 0).toFixed(2) + ' · ' + (estado.abierta ? 'ABIERTA' : 'cerrada') + ' · VAD ' + estado.vad + ' · margen ' + CFG.MARGEN_DB + ' · cerrado ' + CFG.CERRADO + ' · ' + CFG.VERSION;
  }
  function fmt(v) { return v === null || v === undefined ? '–' : Math.round(v); }

  // ---------- intercepción del micrófono ----------
  var original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = function (c) {
    if (modo === 'off' || !c || !c.audio || c.video) return original(c);
    var base = (c.audio && typeof c.audio === 'object') ? c.audio : {};
    var aud = Object.assign({}, base, { echoCancellation: true, noiseSuppression: true, autoGainControl: CFG.AGC, voiceIsolation: true, channelCount: 1 });
    return original({ audio: aud, video: false }).catch(function () { return original(c); }).then(function (crudo) {
      return procesar(crudo).catch(function (e) { estado.error = String(e && e.message || e); console.warn('[filtro_voz] sin filtro:', e); return crudo; });
    });
  };

  function procesar(crudo) {
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx || !window.AudioWorkletNode) return Promise.reject(new Error('sin AudioWorklet'));
    var ctx = new Ctx({ latencyHint: 'interactive' });
    var url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
    return ctx.audioWorklet.addModule(url).then(function () {
      URL.revokeObjectURL(url);
      if (ctx.state === 'suspended') ctx.resume().catch(function () {});
      var src = ctx.createMediaStreamSource(crudo);
      var nodo = new AudioWorkletNode(ctx, 'filtro-voz', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], processorOptions: { cfg: CFG } });
      var dest = ctx.createMediaStreamDestination();
      src.connect(nodo); nodo.connect(dest);
      var salida = dest.stream, pista = salida.getAudioTracks()[0];
      var terminado = false, altoDesde = 0;
      function cerrar() {
        if (terminado) return; terminado = true;
        crudo.getTracks().forEach(function (t) { try { t.stop(); } catch (_) {} });
        try { nodo.port.close(); } catch (_) {}
        ctx.close().catch(function () {});
        estado.llamada = false; estado.ruidoAlto = false; uiPintar();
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
      nodo.port.onmessage = function (ev) {
        var d = ev.data;
        if (d.frame) {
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
      estado.llamada = true; estado.error = null; uiPintar();
      return salida;
    });
  }
})();

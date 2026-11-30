/* marca.js v2 – Demo Banco & Seguros (Belltech powered by NiCE)
   Toma el nombre de la asistente y del banco de la planilla (API v6.45+, GET accion=marca) y los reemplaza en la página:
   textos, atributos (placeholder, title, aria-label, alt) y el título de la pestaña, también en lo que se agrega después.
   No toca los widgets de Cognigy (chat y llamada): ahí los nombres los pone Cognigy.
   v2: ya NO se ve "Sofía" en la primera visita (incógnito): mientras llega la planilla usa el último nombre guardado en el
       navegador o, si no hay, el nombre por defecto de este archivo (DEF, hoy Eleonora). Guarda el texto
       original de cada elemento, así si la planilla trae otro nombre lo cambia al instante, sin recargar la página.
       La página se oculta solo hasta aplicar los nombres (milisegundos), no hasta que responde la API.
   Para usarlo: <script src="config.js"></script> y después <script src="marca.js"></script>, dentro del <head>. */
(function () {
  // Nombre por defecto mientras llega la planilla (primera visita / incógnito). Si cambiás el nombre en la planilla para siempre, cambialo también acá.
  var DEF = { asistente: 'Eleonora', banco: 'Banco & Seguros Belltech', banco_corto: 'Banco & Seguros' };
  var KEY = 'bt_marca_v1', M = null;
  var orig = new WeakMap(), hecho = new WeakMap(), origAtr = new WeakMap(), origTitulo = null, tituloHecho = null;
  try { M = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) {}
  if (!M || !M.asistente) M = { asistente: DEF.asistente, banco: DEF.banco, banco_corto: DEF.banco_corto };
  window.BT_MARCA = M;
  var root = document.documentElement, oculto = true;
  root.style.visibility = 'hidden';
  setTimeout(mostrar, 1500);   // respaldo: nunca queda oculta más de 1,5 s
  function mostrar() { if (oculto) { oculto = false; root.style.visibility = ''; } }

  function cambiar(t) {
    if (!t) return t;
    if (t.indexOf('Sofía') < 0 && t.indexOf('Banco & Seguros') < 0 && t.indexOf('Banco &amp; Seguros') < 0) return t;
    return t.split('Banco & Seguros Belltech').join('\u0001B\u0001').split('Banco &amp; Seguros Belltech').join('\u0001B\u0001')
      .split('Banco & Seguros').join('\u0001C\u0001').split('Banco &amp; Seguros').join('\u0001C\u0001')
      .split('Sofía').join('\u0001A\u0001')
      .split('\u0001B\u0001').join(M.banco || DEF.banco).split('\u0001C\u0001').join(M.banco_corto || DEF.banco_corto)
      .split('\u0001A\u0001').join(M.asistente || DEF.asistente);
  }
  function excluido(el) {
    for (var n = el; n && n.nodeType === 1 && n !== document.body && n !== document.documentElement; n = n.parentNode) {   // v2: body/html no cuentan (body puede tener la clase "no-webchat")
      var id = (n.id || '') + ' ' + (typeof n.className === 'string' ? n.className : '');
      if (/webchat|webrtc|cognigy/i.test(id) || n.hasAttribute('data-cognigy-webchat-root') || /^(SCRIPT|STYLE|TEXTAREA)$/.test(n.tagName)) return true;
    }
    return false;
  }
  var ATR = ['placeholder', 'title', 'aria-label', 'alt', 'value'];
  function nodo(n) {
    if (n.nodeType === 3) {
      if (!n.parentNode || excluido(n.parentNode)) return;
      if (hecho.get(n) !== n.data) orig.set(n, n.data);   // texto nuevo (no lo escribimos nosotros): es el original
      var o = orig.get(n), v = cambiar(o);
      if (v !== n.data) n.data = v;
      hecho.set(n, n.data);
    } else if (n.nodeType === 1) {
      if (excluido(n)) return;
      var oa = origAtr.get(n) || {}, ha = n.__btHecho || {};
      ATR.forEach(function (a) {
        if (!n.hasAttribute(a) || (a === 'value' && !/^(BUTTON|INPUT)$/.test(n.tagName)) || (a === 'value' && n.tagName === 'INPUT' && !/^(button|submit)$/i.test(n.type))) return;
        var x = n.getAttribute(a);
        if (ha[a] !== x) oa[a] = x;
        var y = cambiar(oa[a]);
        if (y !== x) n.setAttribute(a, y);
        ha[a] = y;
      });
      origAtr.set(n, oa); n.__btHecho = ha;
      for (var c = n.firstChild; c; c = c.nextSibling) nodo(c);
    }
  }
  function aplicar() {
    if (!document.body) return;
    if (tituloHecho !== document.title) origTitulo = document.title;
    document.title = cambiar(origTitulo); tituloHecho = document.title;
    nodo(document.body);
  }
  var obs = new MutationObserver(function (ls) {
    ls.forEach(function (l) {
      if (l.type === 'characterData') nodo(l.target);
      else if (l.type === 'attributes') nodo(l.target);
      else l.addedNodes.forEach(nodo);
    });
  });
  function arrancar() {
    aplicar();
    mostrar();
    obs.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATR });
    var api = (window.DEMO_CONFIG || {}).BYS_API_URL;
    if (!api) return;
    fetch(api + '?accion=marca&_=' + Date.now()).then(function (r) { return r.json(); }).then(function (r) {
      if (!r || !r.ok || !r.asistente) return;
      var nuevo = { asistente: r.asistente, banco: r.banco || DEF.banco, banco_corto: r.banco_corto || DEF.banco_corto };
      if (r.asistente2) nuevo.asistente2 = r.asistente2;
      try { localStorage.setItem(KEY, JSON.stringify(nuevo)); } catch (e) {}
      var cambio = M.asistente !== nuevo.asistente || M.banco !== nuevo.banco || M.banco_corto !== nuevo.banco_corto;
      M = nuevo; window.BT_MARCA = M;
      if (cambio) aplicar();   // v2: se reemplaza al instante desde el texto original (sin recargar)
      try { window.dispatchEvent(new CustomEvent('bt-marca', { detail: M })); } catch (e) {}
    }).catch(function () {});
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', arrancar); else arrancar();
  window.BT_MARCA_TXT = cambiar;
})();

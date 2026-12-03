// =====================================================================
//  CONFIGURACIÓN DE LA DEMO - completá solo estos 3 valores
//  (todas son URLs públicas de endpoints de Cognigy, no van claves acá)
// =====================================================================
window.DEMO_CONFIG = {
  // 1) Webchat v3 -> Deploy > Endpoints > Webchat > "Config URL"
  WEBCHAT_CONFIG_URL: "https://endpoint-trial.cognigy.ai/5c06317ecc489195073031a3b66851daf02a0dbe17dd769cd988dc43276fc1d6",

  // 2) Click to Call -> Endpoint de Voice Gateway > "Endpoint URL"
  //    Convertir: wss://endpoint-trial.cognigy.ai/<token>/voiceGateway
  //          ->   https://endpoint-trial.cognigy.ai/<token>
  VOICE_ENDPOINT_URL: "https://endpoint-trial.cognigy.ai/5691f148eca1748ff9498059ec2dd9db7b77bb7e2d7367e0ac4d58f4704cd853",

  // 3) Email (simulado) -> Endpoint REST > "Endpoint URL"
  //    Dejar vacío ("") para ocultar el formulario hasta configurarlo.
  REST_ENDPOINT_URL: "",

  // 4) API de datos de la demo · config v2: Cloudflare Worker "bys-api" (lee y escribe BCM directo, sin la cuota de Google).
  //    Antes (Apps Script): https://script.google.com/macros/s/AKfycbw8xuOLZVk5U4sBUwLbaLAjuILVLLL-nv9RT0QcOrFBvn_4rnnkJe_w7Ly2Nt350cOI/exec
  //    Es pública; la clave de escritura NO va acá.
  BYS_API_URL: "https://bys-api.bt-arg-demo.workers.dev/",

  // 5) Formulario de alta por QR (Google Form creado por crearFormulario() del Apps Script)
  ALTA_FORM_URL: "https://docs.google.com/forms/d/e/1FAIpQLScfzQxufYXLBvjbnMpdkII1rzEJ-8u12m4mertHcGZ6DEwUFw/viewform",

  // Color principal de la marca (webchat y sitio)
  PRIMARY_COLOR: "#FF6418"
};

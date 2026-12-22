// Recorded from a session: real chunk sizes and times of a streamed Write. Generated once; do not edit.
export default {
 "tool": "Write",
 "agentId": null,
 "input": {
  "file_path": "index.html",
  "content": "<!doctype html>\n<html lang=\"es\">\n<head>\n  <meta charset=\"utf-8\">\n  <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n  <title>Estudio Norte · Diseño de producto</title>\n  <style>\n    :root {\n      --ink: #1d1d1b;\n      --paper: #f6f4ef;\n      --accent: #c2410c;\n      --muted: #57534e;\n      --card: #ffffff;\n      --radius: 16px;\n    }\n    * { box-sizing: border-box; }\n    body { margin: 0; font: 17px/1.55 system-ui, -apple-system, \"Segoe UI\", sans-serif; background: var(--paper); color: var(--ink); }\n    a { color: inherit; }\n    .wrap { max-width: 1180px; margin: 0 auto; padding: 0 32px; }\n    header { position: sticky; top: 0; background: rgba(246, 244, 239, 0.92); backdrop-filter: blur(8px); border-bottom: 1px solid #e7e5e4; z-index: 10; }\n    header .wrap { display: flex; align-items: center; justify-content: space-between; height: 72px; }\n    .logo { font-weight: 800; letter-spacing: -0.02em; font-size: 22px; }\n    .logo span { color: var(--accent); }\n    nav ul { display: flex; gap: 28px; list-style: none; margin: 0; padding: 0; }\n    nav a { text-decoration: none; color: var(--muted); font-weight: 500; }\n    nav a:hover { color: var(--ink); }\n    .cta { background: var(--ink); color: #fff; padding: 10px 18px; border-radius: 999px; text-decoration: none; font-weight: 600; }\n    .hero { padding: 120px 0 96px; display: grid; grid-template-columns: 1.2fr 1fr; gap: 64px; align-items: center; }\n    .eyebrow { text-transform: uppercase; letter-spacing: 0.12em; font-size: 13px; color: var(--accent); font-weight: 700; }\n    .hero h1 { font-size: clamp(40px, 6vw, 72px); line-height: 1.02; letter-spacing: -0.03em; margin: 12px 0 20px; }\n    .hero p { font-size: 20px; color: var(--muted); max-width: 34ch; }\n    .hero .actions { display: flex; gap: 16px; margin-top: 32px; }\n    .ghost { padding: 10px 18px; border-radius: 999px; border: 1px solid #d6d3d1; text-decoration: none; font-weight: 600; }\n    .visual { aspect-ratio: 4 / 5; border-radius: 28px; background: radial-gradient(120% 90% at 20% 10%, #fdba74 0%, #c2410c 45%, #431407 100%); box-shadow: 0 40px 80px -40px rgba(67, 20, 7, 0.6); }\n    .section { padding: 96px 0; }\n    .section h2 { font-size: 40px; letter-spacing: -0.02em; margin: 0 0 40px; }\n    .services { display: grid; grid-template-columns: repeat(3, 1fr); gap: 24px; }\n    .card { background: var(--card); border-radius: var(--radius); padding: 32px; border: 1px solid #ece9e4; }\n    .card h3 { margin: 0 0 8px; font-size: 22px; }\n    .card p { margin: 0; color: var(--muted); }\n    .stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 24px; border-top: 1px solid #e7e5e4; padding-top: 48px; }\n    .stat strong { display: block; font-size: 48px; letter-spacing: -0.03em; }\n    .stat span { color: var(--muted); }\n    .quote { background: var(--ink); color: #f5f5f4; border-radius: 28px; padding: 72px; font-size: 30px; line-height: 1.3; letter-spacing: -0.01em; }\n    .quote cite { display: block; margin-top: 24px; font-size: 16px; font-style: normal; color: #d6d3d1; }\n    footer { padding: 48px 0 64px; color: var(--muted); font-size: 15px; }\n    footer .wrap { display: flex; justify-content: space-between; }\n    @media (max-width: 860px) {\n      nav ul { display: none; }\n      .hero { grid-template-columns: 1fr; padding-top: 64px; }\n      .services, .stats { grid-template-columns: 1fr 1fr; }\n      .quote { padding: 40px; font-size: 24px; }\n    }\n  </style>\n</head>\n<body>\n  <header>\n    <div class=\"wrap\">\n      <div class=\"logo\">Estudio<span>·</span>Norte</div>\n      <nav aria-label=\"Principal\">\n        <ul>\n          <li><a href=\"#servicios\">Servicios</a></li>\n          <li><a href=\"#proyectos\">Proyectos</a></li>\n          <li><a href=\"#estudio\">Estudio</a></li>\n          <li><a href=\"#contacto\">Contacto</a></li>\n        </ul>\n      </nav>\n      <a class=\"cta\" href=\"#contacto\">Hablemos</a>\n    </div>\n  </header>\n\n  <main>\n    <section class=\"wrap hero\">\n      <div>\n        <div class=\"eyebrow\">Diseño de producto digital</div>\n        <h1>Interfaces que se entienden a la primera.</h1>\n        <p>Investigamos, diseñamos y prototipamos productos digitales con equipos que quieren decidir con datos y no con opiniones.</p>\n        <div class=\"actions\">\n          <a class=\"cta\" href=\"#contacto\">Empezar un proyecto</a>\n          <a class=\"ghost\" href=\"#proyectos\">Ver proyectos</a>\n        </div>\n      </div>\n      <div class=\"visual\" role=\"img\" aria-label=\"Degradado cálido de naranja a marrón\"></div>\n    </section>\n\n    <section class=\"wrap section\" id=\"servicios\">\n      <h2>Qué hacemos</h2>\n      <div class=\"services\">\n        <article class=\"card\">\n          <h3>Investigación</h3>\n          <p>Entrevistas, pruebas con usuarios y análisis para saber qué problema merece resolverse.</p>\n        </article>\n        <article class=\"card\">\n          <h3>Diseño de interfaz</h3>\n          <p>Sistemas de diseño, flujos y pantallas listas para construir, accesibles desde el primer día.</p>\n        </article>\n        <article class=\"card\">\n          <h3>Prototipos</h3>\n          <p>Prototipos navegables con código real para validar antes de invertir en desarrollo.</p>\n        </article>\n      </div>\n    </section>\n\n    <section class=\"wrap section\" id=\"proyectos\">\n      <div class=\"stats\">\n        <div class=\"stat\"><strong>48</strong><span>productos lanzados</span></div>\n        <div class=\"stat\"><strong>12</strong><span>años de oficio</span></div>\n        <div class=\"stat\"><strong>96 %</strong><span>clientes que repiten</span></div>\n        <div class=\"stat\"><strong>AA</strong><span>accesibilidad por defecto</span></div>\n      </div>\n    </section>\n\n    <section class=\"wrap section\" id=\"estudio\">\n      <blockquote class=\"quote\">\n        «Nos ayudaron a ver el producto con los ojos de quien lo usa. Cambiamos el rumbo en dos semanas y acertamos.»\n        <cite>Laura Méndez, directora de producto</cite>\n      </blockquote>\n    </section>\n  </main>\n\n  <footer id=\"contacto\">\n    <div class=\"wrap\">\n      <span>Estudio Norte · Madrid</span>\n      <a href=\"mailto:hola@example.com\">hola@example.com</a>\n    </div>\n  </footer>\n</body>\n</html>\n"
 },
 "chunks": [
  [
   4,
   ""
  ],
  [
   94,
   "{\"file_path\": \"i"
  ],
  [
   145,
   "ndex.html\""
  ],
  [
   200,
   ""
  ],
  [
   248,
   ""
  ],
  [
   296,
   ""
  ],
  [
   345,
   ""
  ],
  [
   498,
   ", \"content\": \"<!doctype html>\\n"
  ],
  [
   547,
   "<html lang=\\\"es\\\">\\n"
  ],
  [
   597,
   "<head>\\n  <meta char"
  ],
  [
   647,
   "set=\\\"utf-8\\\">"
  ],
  [
   698,
   "\\n  <meta name=\\\"view"
  ],
  [
   747,
   "port\\\" content=\\\"width=device-"
  ],
  [
   801,
   "width, initial-scale="
  ],
  [
   847,
   "1\\\">\\n  <title>"
  ],
  [
   897,
   "Estudio Nor"
  ],
  [
   947,
   "te ·"
  ],
  [
   998,
   " Di"
  ],
  [
   1047,
   "seño de producto</title>"
  ],
  [
   1098,
   "\\n  <style>\\n    :"
  ],
  [
   1150,
   "root {"
  ],
  [
   1198,
   "\\n      --ink: #1"
  ],
  [
   1248,
   "d1d1b;\\n      "
  ],
  [
   1298,
   "--paper: #f6f"
  ],
  [
   1351,
   "4ef;\\n      --acc"
  ],
  [
   1401,
   "ent: #c"
  ],
  [
   1451,
   "2410c;\\n      --mu"
  ],
  [
   1498,
   "ted: #57"
  ],
  [
   1548,
   "534e;\\n      --card"
  ],
  [
   1599,
   ": #ffffff;"
  ],
  [
   1649,
   "\\n      --radius: 16px"
  ],
  [
   1700,
   ";\\n    }\\n    * {"
  ],
  [
   1749,
   " box-sizing: border-"
  ],
  [
   1799,
   "box; }\\n    body { marg"
  ],
  [
   1849,
   "in: 0; font: "
  ],
  [
   1900,
   "17px/1.55"
  ],
  [
   1950,
   " system-ui, -"
  ],
  [
   2002,
   "apple-system, \\\""
  ],
  [
   2049,
   "Segoe UI\\\", s"
  ],
  [
   2100,
   "ans-serif; background: var"
  ],
  [
   2150,
   "(--paper); color: var"
  ],
  [
   2201,
   "(--ink); }\\n    "
  ],
  [
   2251,
   "a"
  ],
  [
   2303,
   " { color: inherit; }"
  ],
  [
   2349,
   "\\n    .w"
  ],
  [
   2400,
   "rap { max-width: "
  ],
  [
   2450,
   "1180"
  ],
  [
   2500,
   "px; margin: 0 "
  ],
  [
   2552,
   "auto; padding: 0"
  ],
  [
   2602,
   " 32px; }\\n    header"
  ],
  [
   2652,
   " { position"
  ],
  [
   2702,
   ": sticky; top: "
  ],
  [
   2755,
   "0; background: r"
  ],
  [
   2800,
   "gba(246"
  ],
  [
   2853,
   ", 244, 239, "
  ],
  [
   2901,
   "0.92); backdrop"
  ],
  [
   2952,
   "-filter: blur(8"
  ],
  [
   3002,
   "px); border-bottom:"
  ],
  [
   3051,
   " 1px solid #"
  ],
  [
   3102,
   "e7e5e4"
  ],
  [
   3152,
   "; z-index: 10"
  ],
  [
   3209,
   "; }\\n    header .wr"
  ],
  [
   3257,
   "ap { display: flex; align"
  ],
  [
   3309,
   "-items: center; justify-"
  ],
  [
   3359,
   "content: space-between; height:"
  ],
  [
   3408,
   " 72px; }\\n    ."
  ],
  [
   3453,
   "logo { font-we"
  ],
  [
   3502,
   "ight: 800; let"
  ],
  [
   3553,
   "ter-spacing: -0"
  ],
  [
   3603,
   ".02em; font-size:"
  ],
  [
   3653,
   " 22px; }\\n    ."
  ],
  [
   3702,
   "logo span { color: var("
  ],
  [
   3753,
   "--accent); }\\n    n"
  ],
  [
   3803,
   "av "
  ],
  [
   3853,
   "ul { display: flex; g"
  ],
  [
   3903,
   "ap: 28px; list-"
  ],
  [
   3952,
   "style: none; margin: "
  ],
  [
   4003,
   "0; padding: 0;"
  ],
  [
   4053,
   " }"
  ],
  [
   4102,
   "\\n    nav a { text-"
  ],
  [
   4154,
   "decoration: none; color:"
  ],
  [
   4204,
   " var(--muted); font-"
  ],
  [
   4252,
   "weight: 500"
  ],
  [
   4302,
   "; }\\n    nav a:"
  ],
  [
   4353,
   "hover { color: var(--"
  ],
  [
   4403,
   "ink); }\\n    .c"
  ],
  [
   4453,
   "ta { background"
  ],
  [
   4504,
   ": var(--ink); color"
  ],
  [
   4553,
   ": #fff; pad"
  ],
  [
   4603,
   "ding: 10"
  ],
  [
   4653,
   "px 18"
  ],
  [
   4703,
   "px; border-radius: "
  ],
  [
   4755,
   "999px; text-decoration"
  ],
  [
   4803,
   ": none; font-weight:"
  ],
  [
   4855,
   " 600; }\\n    .h"
  ],
  [
   4903,
   "ero { padding: 120px"
  ],
  [
   4954,
   " 0 96px; display"
  ],
  [
   5005,
   ": grid; grid-template"
  ],
  [
   5054,
   "-columns: 1.2"
  ],
  [
   5104,
   "fr 1fr; g"
  ],
  [
   5154,
   "ap: 64"
  ],
  [
   5204,
   "px; align-items: center;"
  ],
  [
   5254,
   " }\\n    .e"
  ],
  [
   5310,
   "yebrow { text"
  ],
  [
   5354,
   "-transform: uppercase"
  ],
  [
   5405,
   "; letter-spacing:"
  ],
  [
   5454,
   " 0.12em; font-"
  ],
  [
   5504,
   "size: 13px; color"
  ],
  [
   5554,
   ": var(--accent); font"
  ],
  [
   5604,
   "-weight: 700; }"
  ],
  [
   5657,
   "\\n    .hero h1 "
  ],
  [
   5705,
   "{ font-size: clamp"
  ],
  [
   5754,
   "(40px, 6"
  ],
  [
   5805,
   "vw, 72px); line"
  ],
  [
   5856,
   "-height: 1.02;"
  ],
  [
   5904,
   " letter-spacing: -"
  ],
  [
   5955,
   "0.03em; margin:"
  ],
  [
   6005,
   " 12"
  ],
  [
   6055,
   "px 0 20"
  ],
  [
   6105,
   "px; }\\n    .hero"
  ],
  [
   6155,
   " p { font"
  ],
  [
   6205,
   "-size: 20"
  ],
  [
   6255,
   "px; color: var(--mu"
  ],
  [
   6304,
   "ted); max-width: 34"
  ],
  [
   6355,
   "ch; }\\n    .h"
  ],
  [
   6405,
   "ero .actions { display: fl"
  ],
  [
   6454,
   "ex; gap: 16px"
  ],
  [
   6505,
   "; margin-top: 32"
  ],
  [
   6557,
   "px; }\\n    .gh"
  ],
  [
   6606,
   "ost { pad"
  ],
  [
   6655,
   "ding: 10"
  ],
  [
   6705,
   "px 18px; border-rad"
  ],
  [
   6756,
   "ius: 999px; border:"
  ],
  [
   6805,
   " 1px solid #"
  ],
  [
   6855,
   "d"
  ],
  [
   6906,
   "6d3d1; text-"
  ],
  [
   6955,
   "decoration: none; font-"
  ],
  [
   7005,
   "weight: 600; }"
  ],
  [
   7056,
   "\\n    .visual { a"
  ],
  [
   7105,
   "spect-ratio: "
  ],
  [
   7155,
   "4 / 5; border-"
  ],
  [
   7205,
   "radius: "
  ],
  [
   7256,
   "28"
  ],
  [
   7306,
   "px; background: rad"
  ],
  [
   7356,
   "ial-gradient(120"
  ],
  [
   7406,
   "% 90"
  ],
  [
   7456,
   "% at 20% 10"
  ],
  [
   7506,
   "%, #fd"
  ],
  [
   7556,
   "ba74 0%, #"
  ],
  [
   7605,
   "c2410c 45%,"
  ],
  [
   7656,
   " #431"
  ],
  [
   7705,
   "407 100%); box"
  ],
  [
   7757,
   "-shadow: 0 "
  ],
  [
   7806,
   "40px 80px -40px"
  ],
  [
   7855,
   " rgba(67, 20"
  ],
  [
   7905,
   ", 7, 0.6"
  ],
  [
   7956,
   "); }\\n    .section"
  ],
  [
   8006,
   " { padding: 96"
  ],
  [
   8056,
   "px 0; }\\n    ."
  ],
  [
   8106,
   "section h2 { font-size"
  ],
  [
   8156,
   ": 40px; letter-"
  ],
  [
   8207,
   "spacing: -0.02"
  ],
  [
   8256,
   "em; margin: 0 "
  ],
  [
   8306,
   "0 40"
  ],
  [
   8356,
   "px; }\\n    .services"
  ],
  [
   8406,
   " { display: grid; grid"
  ],
  [
   8455,
   "-template-columns: repe"
  ],
  [
   8506,
   "at(3, 1fr"
  ],
  [
   8556,
   "); gap: 24px;"
  ],
  [
   8606,
   " }\\n    .card"
  ],
  [
   8657,
   " { background: var(--card);"
  ],
  [
   8706,
   " border-radius: var(--"
  ],
  [
   8758,
   "radius); padding: 32"
  ],
  [
   8807,
   "px; border: 1px sol"
  ],
  [
   8859,
   "id #"
  ],
  [
   8906,
   "ece9"
  ],
  [
   8957,
   "e4"
  ],
  [
   9007,
   "; }\\n    .card h3"
  ],
  [
   9057,
   " { margin: 0 "
  ],
  [
   9107,
   "0 8"
  ],
  [
   9158,
   "px; font-size: 22"
  ],
  [
   9206,
   "px; }\\n    .card p"
  ],
  [
   9257,
   " { margin: 0; color"
  ],
  [
   9308,
   ": var(--muted); }"
  ],
  [
   9358,
   "\\n    .stats { display:"
  ],
  [
   9407,
   " grid; grid-template-"
  ],
  [
   9457,
   "columns: repeat(4"
  ],
  [
   9509,
   ", 1fr); gap"
  ],
  [
   9557,
   ": 24px; border-top"
  ],
  [
   9607,
   ": 1px solid #e"
  ],
  [
   9657,
   "7e5e4; padding"
  ],
  [
   9708,
   "-top: 48"
  ],
  [
   9759,
   "px; }\\n    .stat"
  ],
  [
   9812,
   " strong { display: block; font"
  ],
  [
   9859,
   "-size: 48px; let"
  ],
  [
   9907,
   "ter-spacing: -0"
  ],
  [
   9957,
   ".03em; }\\n    ."
  ],
  [
   10010,
   "stat span { color: var("
  ],
  [
   10057,
   "--muted); }\\n    ."
  ],
  [
   10107,
   "quote { background: var(--"
  ],
  [
   10158,
   "ink); color: #f"
  ],
  [
   10208,
   "5f5f4; border-"
  ],
  [
   10258,
   "radius: 28"
  ],
  [
   10308,
   "px; padding: 72"
  ],
  [
   10358,
   "px; font-size: 30"
  ],
  [
   10407,
   "px; line-height: 1"
  ],
  [
   10457,
   ".3"
  ],
  [
   10507,
   "; letter-spacing:"
  ],
  [
   10557,
   " -0.01em; }"
  ],
  [
   10609,
   "\\n    .quote cite { display"
  ],
  [
   10658,
   ": block; margin-top:"
  ],
  [
   10708,
   " 24px; font-size:"
  ],
  [
   10760,
   " 16px; font-style:"
  ],
  [
   10808,
   " normal; color: #d6"
  ],
  [
   10859,
   "d3d1; }\\n    "
  ],
  [
   10907,
   "footer { padding: 48"
  ],
  [
   10958,
   "px 0 64px; color"
  ],
  [
   11008,
   ": var(--muted); font"
  ],
  [
   11058,
   "-size: 15"
  ],
  [
   11109,
   "px; }\\n    footer ."
  ],
  [
   11158,
   "wrap { display: flex"
  ],
  [
   11208,
   "; justify-content: space-"
  ],
  [
   11260,
   "between; }\\n    @media ("
  ],
  [
   11308,
   "max-width: 860"
  ],
  [
   11359,
   "px) {\\n      n"
  ],
  [
   11409,
   "av ul { display: none;"
  ],
  [
   11458,
   " }\\n      .hero {"
  ],
  [
   11510,
   " grid-template-columns:"
  ],
  [
   11558,
   " 1fr; padding-"
  ],
  [
   11611,
   "top: 64px; }"
  ],
  [
   11659,
   "\\n      .services, .stats {"
  ],
  [
   11708,
   " grid-template-columns:"
  ],
  [
   11759,
   " 1fr "
  ],
  [
   11808,
   "1fr; }\\n      ."
  ],
  [
   11860,
   "quote { padding: 40"
  ],
  [
   11909,
   "px; font-size: 24"
  ],
  [
   11959,
   "px; }\\n    }\\n  "
  ],
  [
   12009,
   "</style>\\n</head>"
  ],
  [
   12059,
   "\\n<body>\\n  <header>"
  ],
  [
   12109,
   "\\n    <div class=\\\"wr"
  ],
  [
   12159,
   "ap\\\">\\n      <div"
  ],
  [
   12209,
   " class=\\\"logo\\\">Estud"
  ],
  [
   12259,
   "io<span>·"
  ],
  [
   12310,
   "</span>Norte</div"
  ],
  [
   12361,
   ">\\n      <nav aria"
  ],
  [
   12411,
   "-label=\\\"Principal\\\">"
  ],
  [
   12459,
   "\\n        <ul>\\n          "
  ],
  [
   12509,
   "<li><a href=\\\"#serv"
  ],
  [
   12559,
   "icios\\\">Servicios"
  ],
  [
   12610,
   "</a></li>\\n          <li"
  ],
  [
   12659,
   "><a href=\\\"#proyect"
  ],
  [
   12709,
   "os\\\">Proyectos"
  ],
  [
   12759,
   "</a></li>\\n          <li"
  ],
  [
   12809,
   "><a href=\\\"#estudio"
  ],
  [
   12860,
   "\\\">Estudio</a>"
  ],
  [
   12910,
   "</li>\\n          <li><"
  ],
  [
   12959,
   "a href=\\\"#contacto\\\">"
  ],
  [
   13011,
   "Contacto</a></li>"
  ],
  [
   13059,
   "\\n        </ul>\\n      "
  ],
  [
   13110,
   "</nav>\\n      <"
  ],
  [
   13161,
   "a class=\\\"cta\\\" href=\\\"#"
  ],
  [
   13210,
   "contacto\\\">Hablem"
  ],
  [
   13262,
   "os</a>\\n    </div"
  ],
  [
   13311,
   ">\\n  </header>\\n\\n  "
  ],
  [
   13372,
   "<main>\\n    <section class"
  ],
  [
   13410,
   "=\\\"wrap hero\\\">"
  ],
  [
   13461,
   "\\n      <div>\\n        <div"
  ],
  [
   13514,
   " class=\\\"eyebrow\\\">"
  ],
  [
   13560,
   "Diseño de producto dig"
  ],
  [
   13610,
   "ital</div>\\n        <h"
  ],
  [
   13661,
   "1>Inter"
  ],
  [
   13711,
   "faces que se"
  ],
  [
   13760,
   " entienden a"
  ],
  [
   13810,
   " la primera."
  ],
  [
   13861,
   "</h1>\\n        <p"
  ],
  [
   13911,
   ">Invest"
  ],
  [
   13960,
   "igamos, diseñam"
  ],
  [
   14010,
   "os y prototipamos product"
  ],
  [
   14061,
   "os dig"
  ],
  [
   14110,
   "itales con equipos que qu"
  ],
  [
   14160,
   "ieren dec"
  ],
  [
   14212,
   "idir con dat"
  ],
  [
   14261,
   "os y"
  ],
  [
   14310,
   " no con opiniones."
  ],
  [
   14360,
   "</p>\\n        <div class=\\\""
  ],
  [
   14410,
   "actions\\\">\\n          <a class"
  ],
  [
   14460,
   "=\\\"cta\\\" href=\\\"#cont"
  ],
  [
   14510,
   "acto\\\">Empez"
  ],
  [
   14564,
   "ar un proyecto"
  ],
  [
   14610,
   "</a>\\n          <a class=\\\""
  ],
  [
   14660,
   "ghost\\\" href=\\\"#proy"
  ],
  [
   14710,
   "ectos\\\">Ver pro"
  ],
  [
   14761,
   "yectos</a>\\n        "
  ],
  [
   14811,
   "</div>\\n      </div>"
  ],
  [
   14860,
   "\\n      <div class=\\\"visual"
  ],
  [
   14911,
   "\\\" role"
  ],
  [
   14960,
   "=\\\"img\\\" aria-label=\\\""
  ],
  [
   15011,
   "Degradado c"
  ],
  [
   15060,
   "álido de"
  ],
  [
   15110,
   " na"
  ],
  [
   15161,
   "ranja a mar"
  ],
  [
   15211,
   "rón\\\"></div>\\n    "
  ],
  [
   15261,
   "</section>\\n\\n    <section class"
  ],
  [
   15310,
   "=\\\"wrap section\\\" id=\\\""
  ],
  [
   15360,
   "servicios\\\">\\n      <h"
  ],
  [
   15414,
   "2>Q"
  ],
  [
   15460,
   "ué hacemos</h2"
  ],
  [
   15511,
   ">\\n      <div class=\\\"services"
  ],
  [
   15560,
   "\\\">\\n        <article class=\\\"card"
  ],
  [
   15610,
   "\\\">\\n          <h3>"
  ],
  [
   15661,
   "Investigación</h3>"
  ],
  [
   15712,
   "\\n          <p>Entrev"
  ],
  [
   15760,
   "istas, p"
  ],
  [
   15813,
   "ruebas con"
  ],
  [
   15861,
   " usuarios y análisis"
  ],
  [
   15911,
   " para"
  ],
  [
   15960,
   " saber q"
  ],
  [
   16011,
   "ué problema mer"
  ],
  [
   16061,
   "ece res"
  ],
  [
   16110,
   "olverse.</p>"
  ],
  [
   16162,
   "\\n        </article>\\n        <article"
  ],
  [
   16211,
   " class=\\\"card\\\">\\n          <h"
  ],
  [
   16261,
   "3>Diseño de inter"
  ],
  [
   16310,
   "faz</h3>"
  ],
  [
   16360,
   "\\n          <p>Sistem"
  ],
  [
   16410,
   "as de diseño, fluj"
  ],
  [
   16464,
   "os y pantallas list"
  ],
  [
   16510,
   "as para constru"
  ],
  [
   16560,
   "ir, acc"
  ],
  [
   16611,
   "esibles desde el primer"
  ],
  [
   16660,
   " día"
  ],
  [
   16711,
   ".</p>\\n        </article"
  ],
  [
   16761,
   ">\\n        <article class=\\\"card"
  ],
  [
   16810,
   "\\\">\\n          <h3>"
  ],
  [
   16861,
   "Prototipos"
  ],
  [
   16910,
   "</h3>\\n          <p>"
  ],
  [
   16963,
   "Prototipos nav"
  ],
  [
   17010,
   "egables con"
  ],
  [
   17060,
   " código"
  ],
  [
   17111,
   " real para validar ant"
  ],
  [
   17166,
   "es de inv"
  ],
  [
   17210,
   "ertir en"
  ],
  [
   17260,
   " desarrollo.</p"
  ],
  [
   17311,
   ">\\n        </article>\\n      "
  ],
  [
   17360,
   "</div>\\n    </section>"
  ],
  [
   17410,
   "\\n\\n    <section class=\\\"wr"
  ],
  [
   17460,
   "ap section\\\" id=\\\"proyect"
  ],
  [
   17511,
   "os\\\">\\n      <div class=\\\""
  ],
  [
   17560,
   "stats\\\">\\n        <div class"
  ],
  [
   17611,
   "=\\\"stat\\\"><strong>"
  ],
  [
   17662,
   "48"
  ],
  [
   17710,
   "</strong><span>productos"
  ],
  [
   17766,
   " lanzados</span></div"
  ],
  [
   17811,
   ">\\n        <div class=\\\"st"
  ],
  [
   17861,
   "at\\\"><strong>12"
  ],
  [
   17911,
   "</strong><span>años"
  ],
  [
   17961,
   " de o"
  ],
  [
   18011,
   "ficio"
  ],
  [
   18060,
   "</span></div>\\n        "
  ],
  [
   18111,
   "<div class=\\\"stat\\\"><str"
  ],
  [
   18160,
   "ong>96"
  ],
  [
   18212,
   " %</strong><span>"
  ],
  [
   18262,
   "clientes que repiten"
  ],
  [
   18313,
   "</span></div>\\n        <div"
  ],
  [
   18362,
   " class=\\\"stat\\\"><strong"
  ],
  [
   18412,
   ">A"
  ],
  [
   18461,
   "A</strong><span>acc"
  ],
  [
   18512,
   "esibilidad por"
  ],
  [
   18560,
   " defecto</span></div>"
  ],
  [
   18610,
   "\\n      </div>\\n    "
  ],
  [
   18660,
   "</section>\\n\\n    <section class=\\\""
  ],
  [
   18711,
   "wrap section\\\" id=\\\"est"
  ],
  [
   18760,
   "udio\\\">\\n      <block"
  ],
  [
   18811,
   "quote class=\\\"quote\\\">"
  ],
  [
   18862,
   "\\n        «N"
  ],
  [
   18911,
   "os ayudaron a "
  ],
  [
   18967,
   "ver el"
  ],
  [
   19011,
   " producto con"
  ],
  [
   19061,
   " los ojos de qu"
  ],
  [
   19111,
   "ien lo usa."
  ],
  [
   19211,
   " Camb"
  ],
  [
   19272,
   "iamos el r"
  ],
  [
   19310,
   "umbo en d"
  ],
  [
   19361,
   "os semanas y ac"
  ],
  [
   19411,
   "ertamos.»\\n        "
  ],
  [
   19461,
   "<cite>La"
  ],
  [
   19511,
   "ura Mé"
  ],
  [
   19566,
   "ndez, directora de producto"
  ],
  [
   19610,
   "</cite>\\n      </bl"
  ],
  [
   19661,
   "ockquote>\\n    </section"
  ],
  [
   19711,
   ">\\n  </main>\\n\\n  "
  ],
  [
   19760,
   "<footer id=\\\"contacto"
  ],
  [
   19812,
   "\\\">\\n    <div class=\\\"w"
  ],
  [
   19862,
   "rap\\\">\\n      <span>"
  ],
  [
   19961,
   "Estudio Norte ·"
  ],
  [
   20010,
   " Madrid</span>\\n      "
  ],
  [
   20061,
   "<"
  ],
  [
   20110,
   "a href=\\\"mailto:hola"
  ],
  [
   20160,
   "@example"
  ],
  [
   20210,
   ".com\\\">hola@example."
  ],
  [
   20261,
   "com</a>\\n    </div"
  ],
  [
   20310,
   ">\\n  </footer>"
  ],
  [
   20360,
   "\\n</body>\\n</html>"
  ],
  [
   20413,
   "\\n"
  ],
  [
   20513,
   "\"}"
  ]
 ]
}


"use strict";

/* ==================================================
   CONFIGURACIÓN GENERAL
================================================== */

const CLAVE_GUARDADO = "control-descarte-v4";
const TIEMPO_LIMPIEZA = 60000;

const EMPRESAS = [
  { id: "larama", nombre: "Larama" },
  { id: "aga", nombre: "Aga" },
  { id: "arenuva", nombre: "Arenuva" }
];

const CAMPOS = [
  { id: "toneladas", decimales: 3, inicial: "0.000" },
  { id: "precio", decimales: 2, inicial: "8.97" },
  { id: "saldo", decimales: 2, inicial: "0.00" },
  { id: "excedente", decimales: 2, inicial: "0.00" }
];

const $ = (id) => document.getElementById(id);

let totalMensaje = null;

let archivoImagen = null;
let urlImagen = null;

let temporizador = null;
let ultimaActividad = Date.now();

let exportando = false;

let registrosKG = [];

/* ==================================================
   MENSAJES DEL SISTEMA
================================================== */

function mostrarEstado(texto = "") {
  $("estado").textContent = texto;
}

function mostrarEstadoImagen(texto = "") {
  $("estado-imagen").textContent = texto;
}

/* ==================================================
   CONVERSIÓN NUMÉRICA EXACTA
================================================== */

function convertir(valor, decimales) {

  const texto = String(valor).trim();

  const patron = new RegExp(
    `^(?:\\d+|\\d{1,3}(?:,\\d{3})+)(?:\\.\\d{1,${decimales}})?$`
  );

  if (!patron.test(texto)) {
    throw new Error("Número incorrecto");
  }

  const [entero, fraccion = ""] = texto
    .replaceAll(",", "")
    .split(".");

  if (BigInt(entero) > 999999999n) {
    throw new Error("Cantidad demasiado grande");
  }

  return (
    BigInt(entero) * 10n ** BigInt(decimales) +
    BigInt(fraccion.padEnd(decimales, "0"))
  );

}

/* ==================================================
   FORMATO DECIMAL EXACTO
================================================== */

function decimalExacto(valor, decimales) {

  const negativo = valor < 0n;

  const absoluto = negativo ? -valor : valor;

  const texto = absoluto
    .toString()
    .padStart(decimales + 1, "0");

  return (
    (negativo ? "-" : "") +
    texto.slice(0, -decimales) +
    "." +
    texto.slice(-decimales)
  );

}

function formatear(valor, decimales) {

  const [entero, fraccion] = decimalExacto(
    valor,
    decimales
  ).split(".");

  return (
    entero.replace(/\B(?=(\d{3})+(?!\d))/g, ",") +
    "." +
    fraccion
  );

}

function dinero(valor) {
  return `S/ ${formatear(valor, 2)}`;
}

function sumar(datos, campo) {

  return datos.reduce(
    (total, empresa) => total + empresa[campo],
    0n
  );

}

/* ==================================================
   LEER DATOS DE LAS EMPRESAS
================================================== */

function leerDatos() {

  return EMPRESAS.map((empresa) => {

    const datos = { ...empresa };

    let valido = true;

    CAMPOS.forEach((campo) => {

      const entrada = $(
        `${empresa.id}-${campo.id}`
      );

      try {

        datos[campo.id] = convertir(
          entrada.value,
          campo.decimales
        );

        entrada.setCustomValidity("");

        entrada.removeAttribute("aria-invalid");

      } catch {

        entrada.setCustomValidity(
          "Ingrese una cantidad válida."
        );

        entrada.setAttribute(
          "aria-invalid",
          "true"
        );

        valido = false;

      }

    });

    if (!valido) {
      return null;
    }

    /* Importe redondeado a céntimos */

    datos.importe =
      (datos.toneladas * datos.precio + 500n) /
      1000n;

    /* Importe + saldo - abonado de más */

    datos.total =
      datos.importe +
      datos.saldo -
      datos.excedente;

    return datos;

  });

}

/* ==================================================
   NORMALIZAR MENSAJES DE WHATSAPP
================================================== */

function normalizarMensaje(texto) {

  return String(texto)

    .replace(/\r\n?/g, "\n")

    .replace(/\u00a0/g, " ")

    .replace(/\u202f/g, " ")

    .replace(/[\u200B-\u200F]/g, "")

    .replace(/[\u202A-\u202E]/g, "")

    .replace(/[\u2060-\u206F]/g, "")

    .replace(/\uFEFF/g, "")

    .replace(/[*_`~]/g, "")

    .replace(/\\[ \t]*(?=\n|$)/g, "")

    .trim();

}

/* ==================================================
   EXTRAER CANTIDADES KG Y TON
================================================== */

function extraerCantidad(linea, nombre) {

  const coincidencia = linea.trim().match(

    /^([0-9][0-9,.]*)[ \t]*(TONELADAS?|TONS?|T|KILOGRAMOS?|KILOS?|KGS?)?[ \t]*\.?[ \t]*$/i

  );

  if (!coincidencia) {

    throw new Error(
      `${nombre}: no se pudo leer la cantidad.`
    );

  }

  let cantidad;

  try {

    cantidad = convertir(
      coincidencia[1],
      3
    );

  } catch {

    throw new Error(
      `${nombre}: formato de cantidad incorrecto.`
    );

  }

  const unidad = (
    coincidencia[2] || ""
  ).toUpperCase();

  let tipoUnidad = "SIN UNIDAD";

  if (
    unidad.startsWith("KG") ||
    unidad.startsWith("KILO")
  ) {

    tipoUnidad = "KG";

  } else if (
    unidad === "T" ||
    unidad.startsWith("TON")
  ) {

    tipoUnidad = "TON";

  }

  /*
    Se mantiene el valor numérico original.

    No se realiza conversión automática
    de kilogramos a toneladas.
  */

  return {
    cantidad,
    unidad: tipoUnidad
  };

}

/* ==================================================
   DETECTAR KG ÚNICAMENTE EN LOS TOTALES

   SE REVISA:
   - TOTAL LARAMA
   - TOTAL AGA
   - TOTAL ARENUVA
   - DESCARTE TOTAL

   SE IGNORA:
   - CAMPO
   - PACKING
   - MERCADO NACIONAL
   - OTROS DETALLES
================================================== */

function detectarKilogramos(texto) {

  const registros = [];

  let empresaActual = null;

  const lineas = normalizarMensaje(texto).split("\n");

  const patronKG =
    /^(TOTAL|DESCARTE[ \t]+TOTAL)[ \t]*:?[ \t]*([0-9][0-9,.]*)[ \t]*(KG|KGS|KILOS?|KILOGRAMOS?)[ \t]*\.?$/i;

  lineas.forEach((lineaOriginal) => {

    const linea = lineaOriginal.trim();

    if (!linea) {
      return;
    }

    /* Identificar empresa */

    const encabezado = linea.match(
      /^(LARAMA|AGA|ARENUVA)[ \t]*:?$/i
    );

    if (encabezado) {

      empresaActual = encabezado[1].toUpperCase();

      return;

    }

    /* Revisar exclusivamente líneas de TOTAL */

    const coincidencia = linea.match(patronKG);

    if (!coincidencia) {
      return;
    }

    const concepto = coincidencia[1]
      .toUpperCase()
      .replace(/\s+/g, " ");

    const cantidad = coincidencia[2];

    /* Descarte total general en KG */

    if (concepto === "DESCARTE TOTAL") {

      registros.push({

        empresa: "GENERAL",

        concepto: "DESCARTE TOTAL",

        cantidad: cantidad,

        unidad: "KG"

      });

      return;

    }

    /* Total de empresa en KG */

    if (concepto === "TOTAL" && empresaActual) {

      registros.push({

        empresa: empresaActual,

        concepto: "TOTAL",

        cantidad: cantidad,

        unidad: "KG"

      });

    }

  });

  return registros;

}

/* ==================================================
   COMPROBAR SUMA TOTAL
================================================== */

function comprobarTotal() {

  let suma = 0n;

  let valido = true;

  EMPRESAS.forEach((empresa) => {

    try {

      suma += convertir(

        $(`${empresa.id}-toneladas`).value,

        3

      );

    } catch {

      valido = false;

    }

  });

  const panel = $("comprobacion");

  const resultado = $("resultado-comprobacion");

  const contieneKG = registrosKG.length > 0;

  const sufijo = contieneKG ? "" : " t";

  $("descarte-total-mensaje").textContent =

    totalMensaje === null

      ? "—"

      : `${formatear(totalMensaje, 3)}${sufijo}`;

  $("descarte-total-calculado").textContent =

    valido

      ? `${formatear(suma, 3)}${sufijo}`

      : "—";

  /* Datos incorrectos */

  if (!valido) {

    panel.dataset.estado = "error";

    $("descarte-diferencia").textContent = "—";

    resultado.textContent =
      "Revise las cantidades ingresadas.";

    return {

      estado: "error",

      texto: resultado.textContent,

      suma: null,

      diferencia: null,

      coincide: false

    };

  }

  /* Sin mensaje ingresado */

  if (totalMensaje === null) {

    panel.dataset.estado = "pendiente";

    $("descarte-diferencia").textContent = "—";

    resultado.textContent =
      "Pega el mensaje y pulsa “Completar y comprobar”.";

    return {

      estado: "pendiente",

      texto: resultado.textContent,

      suma,

      diferencia: null,

      coincide: false

    };

  }

  /* Calcular diferencia */

  const diferencia = suma - totalMensaje;

  const coincide = diferencia === 0n;

  $("descarte-diferencia").textContent =

    `${formatear(diferencia, 3)}${sufijo}`;

  /* Totales correctos sin KG */

  if (coincide && !contieneKG) {

    panel.dataset.estado = "correcto";

    resultado.textContent =

      "CORRECTO: la suma coincide con el descarte total.";

  }

  /* Suma correcta con algún total en KG */

  else if (coincide && contieneKG) {

    panel.dataset.estado = "advertencia";

    resultado.textContent =

      "La suma total coincide, pero se detectaron totales expresados en KG.";

  }

  /* Suma incorrecta */

  else {

    panel.dataset.estado = "error";

    resultado.textContent =

      "NO COINCIDE: revise la diferencia entre la suma de las empresas y el descarte total.";

  }

  return {

    estado: panel.dataset.estado,

    texto: resultado.textContent,

    suma,

    diferencia,

    coincide

  };

}

/* ==================================================
   GENERAR LISTA DE TOTALES EN KG
================================================== */

function completarListaAdvertencias(idLista) {

  const lista = $(idLista);

  if (!lista) {
    return;
  }

  lista.replaceChildren();

  registrosKG.forEach((registro) => {

    const elemento = document.createElement("li");

    const empresa = document.createElement("strong");

    empresa.textContent = registro.empresa;

    const detalle = document.createTextNode(

      ` — ${registro.concepto}: `

    );

    const cantidad = document.createElement("strong");

    cantidad.className = "cantidad-kg";

    cantidad.textContent =

      `${registro.cantidad} KG`;

    elemento.append(

      empresa,

      detalle,

      cantidad

    );

    lista.appendChild(elemento);

  });

}

/* ==================================================
   MOSTRAR ADVERTENCIA EN EL REPORTE
================================================== */

function actualizarAdvertenciaKG(comprobacion) {

  const panel = $("advertencia-kg");

  if (!panel) {
    return;
  }

  if (!registrosKG.length) {

    panel.hidden = true;

    $("advertencia-resultado").textContent = "";

    $("lista-advertencias-kg").replaceChildren();

    return;

  }

  panel.hidden = false;

  let mensaje = "";

  if (comprobacion.coincide) {

    mensaje =

      "La suma total coincide: " +

      formatear(comprobacion.suma, 3) 

      ;

  } else {

    mensaje =

      "La suma total no coincide o existen datos " ;

    if (comprobacion.diferencia !== null) {

      mensaje +=

        " Diferencia: " +

        formatear(comprobacion.diferencia, 3) +

        ".";

    }

  }

  $("advertencia-resultado").textContent = mensaje;

  completarListaAdvertencias(

    "lista-advertencias-kg"

  );

}

/* ==================================================
   VENTANA EMERGENTE DE ADVERTENCIA
================================================== */

function mostrarAdvertenciaKG(comprobacion) {

  if (!registrosKG.length) {
    return;
  }

  actualizarAdvertenciaKG(comprobacion);

  const dialogo = $("dialogo-advertencia-kg");

  if (!dialogo) {
    return;
  }

  let mensaje;

  if (comprobacion.coincide) {

    mensaje =

      "La suma total coincide correctamente: " +

      formatear(comprobacion.suma, 3) ;

  } else {

    mensaje =

      "La suma total no coincide. Además, " +

      "se encontraron totales expresados en KG.";

    if (comprobacion.diferencia !== null) {

      mensaje +=

        " Diferencia: " +

        formatear(comprobacion.diferencia, 3) +

        ".";

    }

  }

  $("mensaje-dialogo-kg").textContent = mensaje;

  completarListaAdvertencias(

    "lista-dialogo-kg"

  );

  if (typeof dialogo.showModal === "function") {

    if (!dialogo.open) {

      dialogo.showModal();

    }

  } else {

    dialogo.setAttribute("open", "");

  }

}

/* ==================================================
   CERRAR ADVERTENCIA
================================================== */

function cerrarAdvertenciaKG() {

  const dialogo = $("dialogo-advertencia-kg");

  if (!dialogo) {
    return;
  }

  if (dialogo.open) {

    if (typeof dialogo.close === "function") {

      dialogo.close();

    } else {

      dialogo.removeAttribute("open");

    }

  }

}

/* ==================================================
   ACTUALIZAR RESULTADOS
================================================== */

function actualizar() {

  const datos = leerDatos();

  datos.forEach((empresa, indice) => {

    $(`${EMPRESAS[indice].id}-total`).textContent =

      empresa

        ? dinero(empresa.total)

        : "—";

  });

  const comprobacion = comprobarTotal();

  actualizarAdvertenciaKG(comprobacion);

  if (datos.some((empresa) => empresa === null)) {

    $("total-toneladas").textContent = "—";

    $("total-general").textContent = "—";

    mostrarEstado("Revise los campos marcados.");

    return null;

  }

  const sufijo = registrosKG.length

    ? " (revisar unidad)"

    : " t";

  $("total-toneladas").textContent =

    `${formatear(sumar(datos, "toneladas"), 3)}${sufijo}`;

  $("total-general").textContent =

    dinero(sumar(datos, "total"));

  return datos;

}

/* ==================================================
   IMPORTAR MENSAJE
================================================== */

function importarMensaje() {

  if (exportando) {
    return;
  }

  reiniciarTemporizador();

  const original = $("mensaje-stock").value.trim();

  if (!original) {

    mostrarEstado("Ingrese el mensaje completo.");

    $("mensaje-stock").focus();

    return;

  }

  const texto = normalizarMensaje(original);

  try {

    /* Extraer descarte total */

    const generales = [

      ...texto.matchAll(

        /^[ \t]*DESCARTE[ \t]+TOTAL[ \t]*:?[ \t]*([0-9][^\n]*)$/gim

      )

    ];

    if (generales.length !== 1) {

      throw new Error(

        "El mensaje debe contener una sola línea DESCARTE TOTAL."

      );

    }

    const referencia = extraerCantidad(

      generales[0][1],

      "DESCARTE TOTAL"

    );

    /* Reconocer empresas con o sin dos puntos */

    const encabezados = [

      ...texto.matchAll(

        /^[ \t]*(LARAMA|AGA|ARENUVA)[ \t]*:?[ \t]*$/gim

      )

    ];

    const cantidades = new Map();

    encabezados.forEach((encabezado, indice) => {

      const id = encabezado[1].toLowerCase();

      const empresa = EMPRESAS.find(

        (item) => item.id === id

      );

      if (cantidades.has(id)) {

        throw new Error(

          `${empresa.nombre} aparece más de una vez.`

        );

      }

      const inicio =

        encabezado.index +

        encabezado[0].length;

      const fin =

        encabezados[indice + 1]?.index ??

        texto.length;

      const bloque = texto.slice(

        inicio,

        fin

      );

      /* Extraer únicamente TOTAL de la empresa */

      const totales = [

        ...bloque.matchAll(

          /^[ \t]*TOTAL[ \t]*:?[ \t]*([0-9][^\n]*)$/gim

        )

      ];

      if (totales.length !== 1) {

        throw new Error(

          `${empresa.nombre} debe contener una sola línea TOTAL.`

        );

      }

      const informacion = extraerCantidad(

        totales[0][1],

        empresa.nombre

      );

      cantidades.set(

        id,

        informacion.cantidad

      );

    });

    /* Verificar empresas faltantes */

    const faltantes = EMPRESAS.filter(

      (empresa) => !cantidades.has(empresa.id)

    );

    if (faltantes.length) {

      throw new Error(

        "Falta el total de: " +

        faltantes

          .map((empresa) => empresa.nombre)

          .join(", ") +

        "."

      );

    }

    /*
      Detectar KG exclusivamente en los totales.

      No se generan advertencias por
      CAMPO, PACKING o MERCADO NACIONAL.
    */

    const kilogramosDetectados =

      detectarKilogramos(texto);

    /* Completar las tablas */

    cantidades.forEach((cantidad, id) => {

      const entrada = $(

        `${id}-toneladas`

      );

      entrada.value =

        formatear(cantidad, 3);

      entrada.setCustomValidity("");

      entrada.removeAttribute(

        "aria-invalid"

      );

    });

    totalMensaje = referencia.cantidad;

    registrosKG = kilogramosDetectados;

    const datos = actualizar();

    const comprobacion = comprobarTotal();

    /* Mostrar advertencia solo si un TOTAL está en KG */

    if (registrosKG.length > 0) {

      mostrarAdvertenciaKG(comprobacion);

    } else {

      cerrarAdvertenciaKG();

    }

    if (datos) {

      mostrarEstado("");

    }

    reiniciarTemporizador();

  } catch (error) {

    mostrarEstado(

      error.message +

      " No se modificaron las tablas."

    );

  }

}

/* ==================================================
   ELIMINAR ALMACENAMIENTO LOCAL
================================================== */

function borrarGuardado() {

  try {

    localStorage.removeItem(

      CLAVE_GUARDADO

    );

  } catch {

    // Continuar sin almacenamiento.

  }

}

function guardarDatos() {

  borrarGuardado();

  return true;

}

function cargarDatos() {

  borrarGuardado();

  return "nuevo";

}

/* ==================================================
   CAMPOS EDITABLES
================================================== */

function prepararEntrada(entrada) {

  let pendiente = null;

  function cancelar() {

    if (pendiente !== null) {

      cancelAnimationFrame(pendiente);

      pendiente = null;

    }

  }

  function seleccionar() {

    cancelar();

    pendiente = requestAnimationFrame(() => {

      pendiente = null;

      if (document.activeElement === entrada) {

        entrada.select();

      }

    });

  }

  entrada.addEventListener(

    "focus",

    seleccionar

  );

  entrada.addEventListener(

    "click",

    seleccionar

  );

  entrada.addEventListener(

    "input",

    () => {

      cancelar();

      const datos = actualizar();

      if (datos) {

        mostrarEstado("");

      }

      reiniciarTemporizador();

    }

  );

  entrada.addEventListener(

    "blur",

    () => {

      cancelar();

      const decimales = Number(

        entrada.dataset.decimales

      );

      if (!entrada.value.trim()) {

        entrada.value =

          decimales === 3

            ? "0.000"

            : "0.00";

      }

      try {

        entrada.value = formatear(

          convertir(

            entrada.value,

            decimales

          ),

          decimales

        );

      } catch {

        // Conservar el valor para permitir su corrección.

      }

      actualizar();

    }

  );

}

/* ==================================================
   LIBERAR IMAGEN GENERADA
================================================== */

function liberarImagen() {

  if (urlImagen) {

    URL.revokeObjectURL(urlImagen);

  }

  archivoImagen = null;

  urlImagen = null;

  const vista = $("vista-previa-imagen");

  vista.hidden = true;

  vista.removeAttribute("src");

  const enlace = $("enlace-descargar-imagen");

  enlace.hidden = true;

  enlace.removeAttribute("href");

  mostrarEstadoImagen("");

}

/* ==================================================
   RESTABLECER DATOS SILENCIOSAMENTE
================================================== */

function restablecerDatos() {

  EMPRESAS.forEach((empresa) => {

    CAMPOS.forEach((campo) => {

      const entrada = $(

        `${empresa.id}-${campo.id}`

      );

      entrada.value = campo.inicial;

      entrada.setCustomValidity("");

      entrada.removeAttribute(

        "aria-invalid"

      );

    });

  });

  $("mensaje-stock").value = "";

  totalMensaje = null;

  registrosKG = [];

  cerrarAdvertenciaKG();

  const dialogoImagen = $("dialogo-imagen");

  if (dialogoImagen.open) {

    dialogoImagen.close();

  }

  liberarImagen();

  borrarGuardado();

  const panelKG = $("advertencia-kg");

  if (panelKG) {

    panelKG.hidden = true;

  }

  if ($("lista-advertencias-kg")) {

    $("lista-advertencias-kg").replaceChildren();

  }

  if ($("lista-dialogo-kg")) {

    $("lista-dialogo-kg").replaceChildren();

  }

  if ($("mensaje-dialogo-kg")) {

    $("mensaje-dialogo-kg").textContent = "";

  }

  actualizar();

  /* Limpieza sin mensajes */

  mostrarEstado("");

}

/* ==================================================
   LIMPIEZA MANUAL
================================================== */

function limpiarDatos() {

  if (exportando) {
    return;
  }

  const confirmar = confirm(

    "¿Desea limpiar todos los datos?"

  );

  if (!confirmar) {

    reiniciarTemporizador();

    return;

  }

  restablecerDatos();

  reiniciarTemporizador();

  $("mensaje-stock").focus();

}

/* ==================================================
   LIMPIEZA AUTOMÁTICA DESPUÉS DE 60 SEGUNDOS
================================================== */

function comprobarInactividad() {

  clearTimeout(temporizador);

  const transcurrido =

    Date.now() - ultimaActividad;

  const restante =

    TIEMPO_LIMPIEZA - transcurrido;

  if (restante > 0) {

    temporizador = setTimeout(

      comprobarInactividad,

      restante

    );

    return;

  }

  /* No interrumpir exportaciones */

  if (exportando) {

    temporizador = setTimeout(

      comprobarInactividad,

      1000

    );

    return;

  }

  restablecerDatos();

  temporizador = null;

}

function reiniciarTemporizador() {

  ultimaActividad = Date.now();

  clearTimeout(temporizador);

  temporizador = setTimeout(

    comprobarInactividad,

    TIEMPO_LIMPIEZA

  );

}

/* ==================================================
   VALIDAR ANTES DE EXPORTAR
================================================== */

function validarAccion() {

  const datos = actualizar();

  if (!datos) {

    const entrada = document.querySelector(

      '#empresas input[aria-invalid="true"]'

    );

    if (entrada) {

      entrada.focus();

      entrada.reportValidity();

    }

    return null;

  }

  const comprobacion = comprobarTotal();

  /* Advertencia exclusivamente para totales en KG */

  if (registrosKG.length > 0) {

    const detalle = registrosKG.map(

      (registro) =>

        `${registro.empresa} - ` +

        `${registro.concepto}: ` +

        `${registro.cantidad} KG`

    ).join("\n");

    const mensaje =

      (comprobacion.coincide

        ? "La suma numérica coincide."

        : "La suma numérica no coincide.") +

      "\n\nSe detectaron los siguientes totales en KG:\n\n" +

      detalle +

      "\n\nNo se realizó conversión de unidades." +

      "\nRevise las cantidades antes de realizar la transferencia." +

      "\n\n¿Desea continuar con la exportación?";

    if (!confirm(mensaje)) {

      return null;

    }

  } else if (

    comprobacion.estado === "error"

  ) {

    if (!confirm(

      "La suma no coincide con el descarte total. " +

      "¿Desea exportar de todas maneras?"

    )) {

      return null;

    }

  }

  return datos;

}

/* ==================================================
   FECHA ACTUAL DE PERÚ
================================================== */

function obtenerFecha() {

  const partes = new Intl.DateTimeFormat(

    "en-CA",

    {

      timeZone: "America/Lima",

      year: "numeric",

      month: "2-digit",

      day: "2-digit"

    }

  ).formatToParts(new Date());

  const valores = {};

  partes.forEach((parte) => {

    valores[parte.type] = parte.value;

  });

  return (

    `${valores.year}-` +

    `${valores.month}-` +

    `${valores.day}`

  );

}

/* ==================================================
   DESCARGAR ARCHIVOS
================================================== */

function descargarArchivo(blob, nombre) {

  const url = URL.createObjectURL(blob);

  const enlace = document.createElement("a");

  enlace.href = url;

  enlace.download = nombre;

  document.body.appendChild(enlace);

  enlace.click();

  enlace.remove();

  setTimeout(() => {

    URL.revokeObjectURL(url);

  }, 60000);

}

/* ==================================================
   EFECTOS VISUALES EN LOS BOTONES
================================================== */

function activarEfectosBotones() {

  const botones = document.querySelectorAll(

    ".boton-efecto"

  );

  const estilo = document.createElement("style");

  estilo.textContent = `

    .boton-efecto {
      transition:
        transform 0.15s ease,
        filter 0.15s ease,
        box-shadow 0.15s ease;
      cursor: pointer;
    }

    .boton-efecto:hover:not(:disabled) {
      filter: brightness(1.06);
    }

    .boton-efecto:active:not(:disabled),
    .boton-presionado {
      transform: scale(0.96);
      filter: brightness(0.84);
    }

    .boton-click {
      animation: efectoClickBoton 0.35s ease;
    }

    @keyframes efectoClickBoton {
      0% {
        transform: scale(0.96);
        filter: brightness(0.85);
      }

      55% {
        transform: scale(1.025);
      }

      100% {
        transform: scale(1);
        filter: brightness(1);
      }
    }

    .boton-efecto:disabled {
      opacity: 0.65;
      cursor: wait;
    }

    .comprobacion[data-estado="advertencia"] {
      border-color: #d99b28;
      background: #fff8e3;
    }

    .comprobacion[data-estado="advertencia"]
    #resultado-comprobacion {
      color: #946200;
    }

    .advertencia-kg {
      padding: 18px;
      margin: 18px 0;
      border: 2px solid #d99b28;
      border-radius: 10px;
      background: #fff8e3;
      color: #704b00;
      line-height: 1.6;
    }

    .advertencia-encabezado {
      display: flex;
      align-items: center;
      gap: 10px;
    }

    .advertencia-encabezado h2 {
      margin: 0;
      font-size: 21px;
    }

    .advertencia-icono {
      font-size: 28px;
    }

    .advertencia-kg li,
    .detalle-advertencias li {
      margin: 10px 0;
    }

    .cantidad-kg {
      color: #b45309;
    }

    .dialogo-advertencia {
      box-sizing: border-box;
      width: calc(100% - 30px);
      max-width: 540px;
      max-height: 90vh;
      overflow-y: auto;
      padding: 25px;
      border: 2px solid #d99b28;
      border-radius: 15px;
      color: #252525;
      background: #ffffff;
      line-height: 1.6;
      box-shadow: 0 15px 50px #00000035;
    }

    .dialogo-advertencia::backdrop {
      background: #00000099;
    }

    .dialogo-advertencia-icono {
      color: #d99b28;
      font-size: 55px;
      text-align: center;
    }

    .dialogo-advertencia h2 {
      margin-top: 0;
      text-align: center;
    }

    .mensaje-dialogo-kg {
      font-weight: bold;
      padding: 14px;
      border-radius: 8px;
      background: #fff8e3;
      color: #704b00;
    }

    .detalle-advertencias {
      border: 1px solid #e6d5ab;
      border-radius: 8px;
      background: #fffdf7;
      padding: 5px 14px;
    }

    .advertencia-transferencia {
      color: #b91c1c;
    }

    .boton-advertencia {
      width: 100%;
      min-height: 52px;
      padding: 12px;
      border: 0;
      border-radius: 8px;
      background: #946200;
      color: white;
      font-weight: bold;
      font-size: 18px;
    }

    @media (prefers-reduced-motion: reduce) {
      .boton-efecto {
        transition: none;
        animation: none;
      }
    }

  `;

  document.head.appendChild(estilo);

  botones.forEach((boton) => {

    boton.addEventListener(

      "pointerdown",

      () => {

        if (boton.disabled) {
          return;
        }

        boton.classList.add(

          "boton-presionado"

        );

      }

    );

    const liberar = () => {

      boton.classList.remove(

        "boton-presionado"

      );

    };

    boton.addEventListener("pointerup", liberar);

    boton.addEventListener("pointerleave", liberar);

    boton.addEventListener("pointercancel", liberar);

    boton.addEventListener(

      "click",

      () => {

        boton.classList.remove(

          "boton-click"

        );

        void boton.offsetWidth;

        boton.classList.add(

          "boton-click"

        );

        setTimeout(() => {

          boton.classList.remove(

            "boton-click"

          );

        }, 350);

      }

    );

  });

}

/* ==================================================
   EXPORTAR EXCEL
================================================== */

async function exportarExcel() {

  if (exportando) {
    return;
  }

  reiniciarTemporizador();

  const datos = validarAccion();

  if (!datos) {
    return;
  }

  if (!window.ExcelJS) {

    mostrarEstado(

      "No se pudo cargar ExcelJS. Revise su conexión."

    );

    return;

  }

  const limite = 999999999999999n;

  const camposExcel = [

    "toneladas",

    "precio",

    "importe",

    "saldo",

    "excedente",

    "total"

  ];

  const excede = (valor) =>

    valor > limite ||

    valor < -limite;

  if (

    datos.some((empresa) =>

      camposExcel.some((campo) =>

        excede(empresa[campo])

      )

    ) ||

    camposExcel.some((campo) =>

      excede(sumar(datos, campo))

    )

  ) {

    mostrarEstado(

      "Las cantidades exceden el límite de precisión de Excel."

    );

    return;

  }

  const boton = $("btn-excel");

  const textoOriginal = boton.textContent;

  boton.disabled = true;

  boton.textContent = "Generando Excel...";

  exportando = true;

  try {

    const comprobacion = comprobarTotal();

    const advertencias = registrosKG.map(

      (registro) => ({ ...registro })

    );

    const libro = new ExcelJS.Workbook();

    libro.creator = "Agrícola Los Médanos";

    libro.created = new Date();

    const hoja = libro.addWorksheet(

      "Control de descarte",

      {

        views: [

          { showGridLines: false }

        ],

        pageSetup: {

          paperSize: 9,

          orientation: "landscape",

          fitToPage: true,

          fitToWidth: 1,

          fitToHeight: 1,

          horizontalCentered: true,

          margins: {

            left: 0.25,

            right: 0.25,

            top: 0.35,

            bottom: 0.35,

            header: 0.15,

            footer: 0.15

          }

        }

      }

    );

    const colores = {

      verde: "FF286440",

      claro: "FFE6F0E4",

      amarillo: "FFFFFF00",

      rojo: "FFBD2028",

      error: "FFFFE9E9",

      advertencia: "FFFFF3CD",

      naranja: "FF946200",

      gris: "FFF2F5F2",

      borde: "FFBAC8BC",

      blanco: "FFFFFFFF",

      texto: "FF202820",

      toneladas: "FFB5E3A0"

    };

    const borde = {};

    ["top", "bottom", "left", "right"]

      .forEach((lado) => {

        borde[lado] = {

          style: "thin",

          color: {

            argb: colores.borde

          }

        };

      });

    const numero = (valor, decimales) =>

      Number(

        decimalExacto(

          valor,

          decimales

        )

      );

    const formatoDinero =

      '"S/ " #,##0.00;[Red]"S/ " -#,##0.00';

    hoja.columns = [

      { width: 27 },

      { width: 25 },

      { width: 4 },

      { width: 27 },

      { width: 25 },

      { width: 4 },

      { width: 27 },

      { width: 25 }

    ];

    /* Aplicar estilos */

    function estilo(celda, opciones = {}) {

      celda.font = {

        name: "Calibri",

        size: 12,

        color: {

          argb: colores.texto

        },

        ...opciones.font

      };

      celda.alignment = {

        vertical: "middle",

        horizontal: "left",

        wrapText: true,

        ...opciones.alignment

      };

      if (opciones.fondo) {

        celda.fill = {

          type: "pattern",

          pattern: "solid",

          fgColor: {

            argb: opciones.fondo

          }

        };

      }

      if (opciones.borde) {

        celda.border = borde;

      }

    }

    function combinar(rango, valor, opciones = {}) {

      hoja.mergeCells(rango);

      const celda = hoja.getCell(

        rango.split(":")[0]

      );

      celda.value = valor;

      estilo(celda, opciones);

      return celda;

    }

    /* Título principal */

    combinar(

      "A1:H2",

      "AGRÍCOLA LOS MÉDANOS",

      {

        fondo: colores.verde,

        font: {

          size: 22,

          bold: true,

          color: {

            argb: colores.blanco

          }

        },

        alignment: {

          horizontal: "center"

        }

      }

    );

    hoja.getRow(1).height = 25;

    hoja.getRow(2).height = 20;

    combinar(

      "A3:H3",

      "CONTROL DE DESCARTE DE ARÁNDANOS",

      {

        font: {

          size: 15,

          bold: true

        },

        alignment: {

          horizontal: "center"

        }

      }

    );

    hoja.getRow(3).height = 26;

    combinar(

      "A4:H4",

      `Fecha: ${obtenerFecha()}`,

      {

        alignment: {

          horizontal: "center"

        }

      }

    );

    /* Comprobación general */

    combinar(

      "A6:H6",

      "COMPROBACIÓN DEL TOTAL",

      {

        fondo: colores.verde,

        font: {

          bold: true,

          color: {

            argb: colores.blanco

          }

        },

        alignment: {

          horizontal: "center"

        }

      }

    );

    const comprobaciones = [

      {

        etiqueta: "Total del mensaje",

        valor:

          totalMensaje === null

            ? "—"

            : numero(totalMensaje, 3),

        col: 1

      },

      {

        etiqueta: "Suma de empresas",

        valor:

          comprobacion.suma === null

            ? "—"

            : numero(comprobacion.suma, 3),

        col: 4

      },

      {

        etiqueta: "Diferencia",

        valor:

          comprobacion.diferencia === null

            ? "—"

            : numero(comprobacion.diferencia, 3),

        col: 7

      }

    ];

    comprobaciones.forEach((item) => {

      const etiqueta = hoja.getCell(

        7,

        item.col

      );

      const valor = hoja.getCell(

        7,

        item.col + 1

      );

      etiqueta.value = item.etiqueta;

      valor.value = item.valor;

      valor.numFmt = "#,##0.000";

      estilo(etiqueta, {

        fondo: colores.gris,

        borde: true,

        font: {

          bold: true

        }

      });

      estilo(valor, {

        fondo: colores.blanco,

        borde: true,

        font: {

          bold: true

        }

      });

    });

    hoja.getRow(7).height = 32;

    combinar(

      "A8:H9",

      comprobacion.texto,

      {

        fondo:

          comprobacion.estado === "error"

            ? colores.error

            : comprobacion.estado === "advertencia"

              ? colores.advertencia

              : colores.claro,

        font: {

          bold: true,

          color: {

            argb:

              comprobacion.estado === "error"

                ? colores.rojo

                : comprobacion.estado === "advertencia"

                  ? colores.naranja

                  : colores.verde

          }

        }

      }

    );

    hoja.getRow(8).height = 24;

    hoja.getRow(9).height = 24;

    /* Cuadros de las empresas */

    datos.forEach((empresa, indice) => {

      const columna = 1 + indice * 3;

      const empresaEnKG = advertencias.some(

        (registro) =>

          registro.empresa === empresa.nombre.toUpperCase()

      );

      hoja.mergeCells(

        11,

        columna,

        11,

        columna + 1

      );

      const titulo = hoja.getCell(

        11,

        columna

      );

      titulo.value =

        empresa.nombre.toUpperCase();

      estilo(titulo, {

        fondo: colores.verde,

        font: {

          size: 16,

          bold: true,

          color: {

            argb: colores.blanco

          }

        },

        alignment: {

          horizontal: "center"

        },

        borde: true

      });

      const filas = [

        {

          etiqueta: "EMPRESA",

          valor: empresa.nombre,

          fondo: colores.amarillo

        },

        {

          etiqueta: "CLIENTE",

          valor: "Agrícola Los Médanos"

        },

        {

          etiqueta: "DESCARTE",

          valor: "Arándanos"

        },

        {

          etiqueta: empresaEnKG

            ? "CANTIDAD (REVISAR KG)"

            : "TONELADAS",

          valor: numero(

            empresa.toneladas,

            3

          ),

          formato: "#,##0.000",

          fondo: empresaEnKG

            ? colores.advertencia

            : colores.toneladas

        },

        {

          etiqueta: "PRECIO S/",

          valor: numero(

            empresa.precio,

            2

          ),

          formato: formatoDinero

        },

        {

          etiqueta: "SALDO S/",

          valor: numero(

            empresa.saldo,

            2

          ),

          formato: formatoDinero

        },

        {

          etiqueta: "ABONARON DE MÁS S/",

          valor: numero(

            empresa.excedente,

            2

          ),

          formato: formatoDinero,

          rojo: true

        },

        {

          etiqueta: "TOTAL S/",

          valor: numero(

            empresa.total,

            2

          ),

          formato: formatoDinero,

          fondo: colores.claro

        }

      ];

      filas.forEach((item, indiceFila) => {

        const fila = 12 + indiceFila;

        const etiqueta = hoja.getCell(

          fila,

          columna

        );

        const valor = hoja.getCell(

          fila,

          columna + 1

        );

        etiqueta.value = item.etiqueta;

        valor.value = item.valor;

        if (item.formato) {

          valor.numFmt = item.formato;

        }

        const opciones = {

          borde: true,

          fondo:

            item.fondo ||

            colores.blanco,

          font: {

            bold: Boolean(item.fondo),

            color: {

              argb:

                item.rojo

                  ? colores.rojo

                  : colores.texto

            }

          }

        };

        estilo(etiqueta, opciones);

        estilo(valor, opciones);

        valor.alignment = {

          vertical: "middle",

          horizontal:

            typeof item.valor === "number"

              ? "right"

              : "left",

          wrapText: true

        };

        hoja.getRow(fila).height = 30;

      });

    });

    hoja.getRow(11).height = 30;

    /* Totales generales */

    combinar(

      "A21:B21",

      advertencias.length

        ? "TOTAL NUMÉRICO (REVISAR)"

        : "TOTAL TONELADAS",

      {

        fondo: colores.verde,

        font: {

          bold: true,

          color: {

            argb: colores.blanco

          }

        },

        alignment: {

          horizontal: "center"

        }

      }

    );

    const totalToneladas = combinar(

      "A22:B23",

      numero(

        sumar(datos, "toneladas"),

        3

      ),

      {

        fondo: colores.claro,

        font: {

          size: 22,

          bold: true

        },

        alignment: {

          horizontal: "center"

        }

      }

    );

    totalToneladas.numFmt = "#,##0.000";

    combinar(

      "D21:H21",

      "TOTAL A PAGAR",

      {

        fondo: colores.verde,

        font: {

          bold: true,

          color: {

            argb: colores.blanco

          }

        },

        alignment: {

          horizontal: "center"

        }

      }

    );

    const totalGeneral = combinar(

      "D22:H23",

      numero(

        sumar(datos, "total"),

        2

      ),

      {

        fondo: colores.claro,

        font: {

          size: 24,

          bold: true

        },

        alignment: {

          horizontal: "center"

        }

      }

    );

    totalGeneral.numFmt = formatoDinero;

    hoja.getRow(21).height = 25;

    hoja.getRow(22).height = 24;

    hoja.getRow(23).height = 24;

    let ultimaFila = 23;

    /* Advertencia únicamente por totales en KG */

    if (advertencias.length > 0) {

      combinar(

        "A25:H25",

        "ADVERTENCIA: TOTALES EXPRESADOS EN KG",

        {

          fondo: colores.advertencia,

          font: {

            bold: true,

            size: 14,

            color: {

              argb: colores.naranja

            }

          }

        }

      );

      hoja.getRow(25).height = 28;

      let fila = 26;

      advertencias.forEach((registro) => {

        combinar(

          `A${fila}:H${fila}`,

          `${registro.empresa} — ` +

          `${registro.concepto}: ` +

          `${registro.cantidad} KG`,

          {

            fondo: colores.advertencia,

            font: {

              size: 12,

              bold: true

            }

          }

        );

        hoja.getRow(fila).height = 26;

        fila++;

      });

      combinar(

        `A${fila}:H${fila + 1}`,

        "No se realizó conversión de unidades. " +

        "Revise los totales expresados en KG " +

        "antes de realizar la transferencia.",

        {

          fondo: colores.error,

          font: {

            bold: true,

            color: {

              argb: colores.rojo

            }

          }

        }

      );

      hoja.getRow(fila).height = 24;

      hoja.getRow(fila + 1).height = 24;

      ultimaFila = fila + 1;

    }

    hoja.pageSetup.printArea =

      `A1:H${ultimaFila}`;

    /* Generar archivo Excel */

    const buffer =

      await libro.xlsx.writeBuffer();

    const blob = new Blob(

      [buffer],

      {

        type:

          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"

      }

    );

    descargarArchivo(

      blob,

      `Control-de-descarte-${obtenerFecha()}.xlsx`

    );

    mostrarEstado("");

  } catch (error) {

    console.error(error);

    mostrarEstado(

      "No se pudo generar el archivo Excel."

    );

  } finally {

    boton.disabled = false;

    boton.textContent = textoOriginal;

    exportando = false;

    reiniciarTemporizador();

  }

}

/* ==================================================
   EXPORTAR IMAGEN PNG
================================================== */

async function exportarImagen() {

  if (exportando) {
    return;
  }

  reiniciarTemporizador();

  const datos = validarAccion();

  if (!datos) {
    return;
  }

  if (!window.html2canvas) {

    mostrarEstado(

      "No se pudo cargar la herramienta de imágenes."

    );

    return;

  }

  const boton = $("btn-png");

  const textoOriginal = boton.textContent;

  boton.disabled = true;

  boton.textContent = "Generando imagen...";

  exportando = true;

  let contenedorTemporal = null;

  try {

    const reporteOriginal = $("reporte");

    const reporte = reporteOriginal.cloneNode(true);

    reporte.classList.add(

      "modo-exportacion"

    );

    const entradasOriginales =

      reporteOriginal.querySelectorAll("input");

    const entradasClonadas =

      reporte.querySelectorAll("input");

    entradasClonadas.forEach(

      (entrada, indice) => {

        const texto = document.createElement("span");

        texto.className = "valor-exportado";

        texto.textContent =

          entradasOriginales[indice].value;

        entrada.replaceWith(texto);

      }

    );

    contenedorTemporal =

      document.createElement("div");

    contenedorTemporal.style.position =

      "absolute";

    contenedorTemporal.style.left =

      "-10000px";

    contenedorTemporal.style.top =

      "0";

    contenedorTemporal.style.width =

      "1180px";

    contenedorTemporal.style.background =

      "#ffffff";

    contenedorTemporal.appendChild(reporte);

    document.body.appendChild(

      contenedorTemporal

    );

    if (document.fonts?.ready) {

      await document.fonts.ready;

    }

    const canvas = await html2canvas(

      reporte,

      {

        scale: 2,

        backgroundColor: "#ffffff",

        useCORS: true,

        logging: false,

        width: reporte.scrollWidth,

        height: reporte.scrollHeight,

        windowWidth: 1400,

        windowHeight: Math.max(

          900,

          reporte.scrollHeight

        )

      }

    );

    const blob = await new Promise(

      (resolve, reject) => {

        canvas.toBlob(

          (resultado) => {

            if (resultado) {

              resolve(resultado);

            } else {

              reject(

                new Error(

                  "No se pudo generar la imagen."

                )

              );

            }

          },

          "image/png"

        );

      }

    );

    liberarImagen();

    const nombre =

      `Control-de-descarte-${obtenerFecha()}.png`;

    if (typeof File === "function") {

      archivoImagen = new File(

        [blob],

        nombre,

        {

          type: "image/png"

        }

      );

    } else {

      archivoImagen = blob;

    }

    urlImagen = URL.createObjectURL(blob);

    const vista = $("vista-previa-imagen");

    vista.src = urlImagen;

    vista.hidden = false;

    const enlace = $("enlace-descargar-imagen");

    enlace.href = urlImagen;

    enlace.download = nombre;

    enlace.hidden = false;

    const dialogo = $("dialogo-imagen");

    if (

      typeof dialogo.showModal === "function"

    ) {

      if (!dialogo.open) {

        dialogo.showModal();

      }

    } else {

      dialogo.setAttribute("open", "");

    }

    mostrarEstadoImagen("");

    mostrarEstado("");

  } catch (error) {

    console.error(error);

    mostrarEstado(

      "No se pudo generar la imagen."

    );

  } finally {

    if (contenedorTemporal) {

      contenedorTemporal.remove();

    }

    boton.disabled = false;

    boton.textContent = textoOriginal;

    exportando = false;

    reiniciarTemporizador();

  }

}

/* ==================================================
   COMPARTIR IMAGEN
================================================== */

async function compartirImagen() {

  if (exportando) {
    return;
  }

  reiniciarTemporizador();

  if (!archivoImagen) {

    mostrarEstadoImagen(

      "Primero genere una imagen."

    );

    return;

  }

  const boton = $("btn-compartir-imagen");

  const textoOriginal = boton.textContent;

  boton.disabled = true;

  boton.textContent = "Preparando...";

  exportando = true;

  try {

    const puedeCompartir =

      typeof navigator.share === "function" &&

      typeof navigator.canShare === "function" &&

      typeof File === "function" &&

      archivoImagen instanceof File &&

      navigator.canShare({

        files: [archivoImagen]

      });

    if (puedeCompartir) {

      await navigator.share({

        files: [archivoImagen]

      });

      mostrarEstadoImagen("");

    } else {

      $("enlace-descargar-imagen").click();

      mostrarEstadoImagen("");

    }

  } catch (error) {

    if (error.name === "AbortError") {

      mostrarEstadoImagen("");

    } else {

      mostrarEstadoImagen(

        "Utilice la opción Descargar imagen."

      );

    }

  } finally {

    boton.disabled = false;

    boton.textContent = textoOriginal;

    exportando = false;

    reiniciarTemporizador();

  }

}

/* ==================================================
   DETECTAR ACTIVIDAD DEL USUARIO
================================================== */

function activarDetectorActividad() {

  const eventos = [

    "pointerdown",

    "keydown",

    "input",

    "touchstart",

    "scroll",

    "wheel"

  ];

  eventos.forEach((evento) => {

    document.addEventListener(

      evento,

      reiniciarTemporizador,

      {

        passive: true,

        capture: true

      }

    );

  });

  /* Verificar al regresar a la pestaña */

  document.addEventListener(

    "visibilitychange",

    () => {

      if (!document.hidden) {

        comprobarInactividad();

      }

    }

  );

  /* Limpiar al regresar desde otra página */

  window.addEventListener(

    "pageshow",

    (evento) => {

      if (evento.persisted) {

        restablecerDatos();

        reiniciarTemporizador();

      }

    }

  );

  /* Eliminar almacenamiento anterior */

  window.addEventListener(

    "pagehide",

    borrarGuardado

  );

}

/* ==================================================
   INICIAR SISTEMA
================================================== */

function iniciarSistema() {

  cargarDatos();

  restablecerDatos();

  /* Preparar campos */

  EMPRESAS.forEach((empresa) => {

    CAMPOS.forEach((campo) => {

      prepararEntrada(

        $(`${empresa.id}-${campo.id}`)

      );

    });

  });

  /* Importar mensaje */

  $("btn-importar").addEventListener(

    "click",

    importarMensaje

  );

  /* Limpiar datos */

  $("btn-limpiar").addEventListener(

    "click",

    limpiarDatos

  );

  /* Exportar Excel */

  $("btn-excel").addEventListener(

    "click",

    exportarExcel

  );

  /* Exportar PNG */

  $("btn-png").addEventListener(

    "click",

    exportarImagen

  );

  /* Compartir imagen */

  $("btn-compartir-imagen").addEventListener(

    "click",

    compartirImagen

  );

  /* Cerrar advertencia */

  const btnEntendido = $("btn-entendido-kg");

  if (btnEntendido) {

    btnEntendido.addEventListener(

      "click",

      (evento) => {

        evento.preventDefault();

        cerrarAdvertenciaKG();

        reiniciarTemporizador();

      }

    );

  }

  /* Importar con CTRL + ENTER o CMD + ENTER */

  $("mensaje-stock").addEventListener(

    "keydown",

    (evento) => {

      if (

        (evento.ctrlKey || evento.metaKey) &&

        evento.key === "Enter"

      ) {

        evento.preventDefault();

        importarMensaje();

      }

    }

  );

  /* Activar funciones complementarias */

  activarEfectosBotones();

  activarDetectorActividad();

  reiniciarTemporizador();

  actualizar();

  mostrarEstado("");

}

/* ==================================================
   EJECUTAR SISTEMA
================================================== */

if (document.readyState === "loading") {

  document.addEventListener(

    "DOMContentLoaded",

    iniciarSistema

  );

} else {

  iniciarSistema();

}

/* ==================================================
   FIN DEL SISTEMA
================================================== */

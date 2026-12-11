// Lector de ZIP en el navegador para «Actualizar desde un ZIP». El servidor nunca descomprime:
// los archivos se suben uno a uno por la ruta normal de Overleaf. Cada entrada se descomprime
// en flujo y se corta en cuanto pasa los límites (protección contra bombas de descompresión).

export const LIMITES_ZIP = {
  zipBytes: 100 * 1024 * 1024,
  entradas: 1000,
  archivoBytes: 50 * 1024 * 1024,
  totalBytes: 200 * 1024 * 1024,
}

export type EntradaZip = { ruta: string; datos: Uint8Array }
export type ResultadoZip = { entradas: EntradaZip[]; ignoradas: string[] }

// Mismos archivos que Overleaf no importa (fileIgnorePattern), más los de sistema.
const IGNORAR_EXT =
  /\.(dvi|aux|log|toc|out|pdfsync|synctex|fdb_latexmk|fls|nlo|ind|glo|gls|glg|bbl|blg|doc|docx|gz|swp)$/i

export function ignorada(ruta: string) {
  const partes = ruta.split('/')
  const nombre = partes.at(-1) || ''
  return (
    partes.some(p =>
      ['__MACOSX', '.git', '.texpadtmp', '.R', '.venv', 'venv'].includes(p)
    ) ||
    (nombre.startsWith('.') && nombre !== '.latexmkrc') ||
    nombre === 'Thumbs.db' ||
    IGNORAR_EXT.test(nombre)
  )
}

function error(mensaje: string): never {
  throw new Error(mensaje)
}

async function inflar(comprimido: Uint8Array, maximo: number) {
  if (typeof DecompressionStream === 'undefined')
    error(
      'Tu navegador no puede abrir ZIP. Actualízalo o usa Chrome o Firefox.'
    )
  const flujo = new Blob([comprimido])
    .stream()
    .pipeThrough(new DecompressionStream('deflate-raw' as CompressionFormat))
  const lector = flujo.getReader()
  const partes: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await lector.read()
    if (done) break
    total += value.length
    if (total > maximo) {
      await lector.cancel()
      error('Un archivo del ZIP es demasiado grande al descomprimirlo.')
    }
    partes.push(value)
  }
  const salida = new Uint8Array(total)
  let pos = 0
  for (const p of partes) {
    salida.set(p, pos)
    pos += p.length
  }
  return salida
}

export async function leerZip(archivo: File): Promise<ResultadoZip> {
  if (archivo.size > LIMITES_ZIP.zipBytes) error('El ZIP supera los 100 MB.')
  const bytes = new Uint8Array(await archivo.arrayBuffer())
  const vista = new DataView(bytes.buffer)
  // Fin del directorio central: firma 0x06054b50 en los últimos 64 KB.
  let fin = -1
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--)
    if (vista.getUint32(i, true) === 0x06054b50) {
      fin = i
      break
    }
  if (fin < 0) error('El archivo no es un ZIP válido.')
  const cantidad = vista.getUint16(fin + 10, true)
  let pos = vista.getUint32(fin + 16, true)
  if (cantidad === 0xffff || pos === 0xffffffff)
    error(
      'El ZIP usa el formato ZIP64; vuelve a comprimirlo con menos archivos.'
    )
  if (cantidad > LIMITES_ZIP.entradas)
    error(`El ZIP tiene más de ${LIMITES_ZIP.entradas} archivos.`)
  const decodificador = new TextDecoder('utf-8', { fatal: true })
  const entradas: EntradaZip[] = []
  const ignoradas: string[] = []
  const vistas = new Set<string>()
  let total = 0
  for (let n = 0; n < cantidad; n++) {
    if (pos + 46 > bytes.length || vista.getUint32(pos, true) !== 0x02014b50)
      error('El ZIP está dañado.')
    const flags = vista.getUint16(pos + 8, true)
    const metodo = vista.getUint16(pos + 10, true)
    const comprimidoBytes = vista.getUint32(pos + 20, true)
    const tamano = vista.getUint32(pos + 24, true)
    const largoNombre = vista.getUint16(pos + 28, true)
    const largoExtra = vista.getUint16(pos + 30, true)
    const largoComentario = vista.getUint16(pos + 32, true)
    const local = vista.getUint32(pos + 42, true)
    const crudo = bytes.subarray(pos + 46, pos + 46 + largoNombre)
    // El Compresor de macOS escribe UTF-8 sin marcarlo: se intenta UTF-8 y, si no, latin1.
    let nombre: string
    try {
      nombre = decodificador.decode(crudo)
    } catch {
      nombre = new TextDecoder('latin1').decode(crudo)
    }
    nombre = nombre.replace(/\\/g, '/')
    pos += 46 + largoNombre + largoExtra + largoComentario
    if (nombre.endsWith('/')) continue
    // Rutas seguras: sin absolutas, sin «..» y sin vacías.
    const partes = nombre.split('/').filter(p => p && p !== '.')
    if (
      nombre.startsWith('/') ||
      partes.some(p => p === '..') ||
      !partes.length
    )
      error(`El ZIP contiene una ruta no válida: ${nombre}`)
    const ruta = partes.join('/')
    if (ignorada(ruta)) {
      ignoradas.push(ruta)
      continue
    }
    if (flags & 0x1) error('El ZIP está cifrado; comprímelo sin contraseña.')
    if (vistas.has(ruta)) error(`El ZIP repite el archivo ${ruta}.`)
    vistas.add(ruta)
    if (tamano > LIMITES_ZIP.archivoBytes) error(`${ruta} supera los 50 MB.`)
    total += tamano
    if (total > LIMITES_ZIP.totalBytes)
      error('El contenido del ZIP supera los 200 MB.')
    if (vista.getUint32(local, true) !== 0x04034b50)
      error('El ZIP está dañado.')
    const inicio =
      local +
      30 +
      vista.getUint16(local + 26, true) +
      vista.getUint16(local + 28, true)
    const comprimido = bytes.subarray(inicio, inicio + comprimidoBytes)
    let datos: Uint8Array
    if (metodo === 0) datos = comprimido
    else if (metodo === 8) datos = await inflar(comprimido, tamano)
    else
      error(`${ruta} usa una compresión no compatible; vuelve a crear el ZIP.`)
    if (datos.length !== tamano) error(`El ZIP está dañado (${ruta}).`)
    entradas.push({ ruta, datos })
  }
  return { entradas, ignoradas }
}

// Texto como lo guarda Overleaf: UTF-8 (o latin1) con las líneas unidas por \n.
export function comoTexto(datos: Uint8Array): string {
  let texto: string
  try {
    texto = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      datos
    )
  } catch {
    texto = new TextDecoder('latin1').decode(datos)
  }
  return texto.split(/\r\n|\n|\r/).join('\n')
}

async function sha(algoritmo: 'SHA-1' | 'SHA-256', datos: Uint8Array) {
  const resumen = await crypto.subtle.digest(algoritmo, datos)
  return Array.from(new Uint8Array(resumen), b =>
    b.toString(16).padStart(2, '0')
  ).join('')
}

export const huellaTexto = (texto: string) =>
  sha('SHA-256', new TextEncoder().encode(texto))

// Hash de Overleaf para archivos binarios: SHA-1 de «blob <tamaño>\0<contenido>», como Git.
export function hashBlob(datos: Uint8Array) {
  const cabecera = new TextEncoder().encode(`blob ${datos.length}\0`)
  const todo = new Uint8Array(cabecera.length + datos.length)
  todo.set(cabecera)
  todo.set(datos, cabecera.length)
  return sha('SHA-1', todo)
}

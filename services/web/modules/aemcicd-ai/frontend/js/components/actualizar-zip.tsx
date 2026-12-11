import { useEffect, useMemo, useState } from 'react'
import { diffLines } from 'diff'
import { getJSON } from '@/infrastructure/fetch-json'
import getMeta from '@/utils/meta'
import OLButton from '@/shared/components/ol/ol-button'
import MaterialIcon from '@/shared/components/material-icon'
import { useFileTreeData } from '@/shared/context/file-tree-data-context'
import { useEditorManagerContext } from '@/features/ide-react/context/editor-manager-context'
import { EntradaZip, comoTexto, hashBlob, huellaTexto, leerZip } from '../zip'

type Estado = 'nuevo' | 'modificado' | 'igual'
type Fila = EntradaZip & { estado: Estado; tipo: 'doc' | 'archivo' | null }
type Huellas = {
  documentos: { ruta: string; huella: string }[]
  archivos: { ruta: string; hash: string | null }[]
}
export type ResultadoActualizacion = {
  actualizados: string[]
  errores: { ruta: string; motivo: string }[]
}

const ERRORES: Record<string, string> = {
  invalid_filename: 'nombre de archivo no válido',
  duplicate_file_name: 'ya existe una carpeta con ese nombre',
  project_has_too_many_files: 'el proyecto llegó al máximo de archivos',
  folder_not_found: 'no se encontró la carpeta',
}

async function subir(
  projectId: string,
  carpetaRaiz: string,
  entrada: EntradaZip
) {
  const partes = entrada.ruta.split('/')
  const nombre = partes.at(-1)!
  const datos = new FormData()
  datos.append('name', nombre)
  datos.append('relativePath', partes.length > 1 ? entrada.ruta : 'null')
  datos.append('qqfile', new Blob([entrada.datos]), nombre)
  const res = await fetch(
    `/project/${projectId}/upload?folder_id=${carpetaRaiz}`,
    {
      method: 'POST',
      headers: { 'X-CSRF-TOKEN': getMeta('ol-csrfToken') },
      body: datos,
    }
  )
  if (res.ok) return
  let codigo = ''
  try {
    codigo = (await res.json())?.error
  } catch {
    // respuesta sin JSON
  }
  if (res.status === 429)
    throw new Error('demasiadas subidas seguidas; espera unos minutos')
  if (res.status === 413) throw new Error('el archivo es demasiado grande')
  throw new Error(ERRORES[codigo] || `error ${res.status}`)
}

function Diferencias({ projectId, fila }: { projectId: string; fila: Fila }) {
  const [partes, setPartes] = useState<ReturnType<typeof diffLines> | null>(
    null
  )
  const [error, setError] = useState('')
  useEffect(() => {
    getJSON<{ texto: string }>(
      `/project/${projectId}/aemcicd-ai/texto?ruta=${encodeURIComponent(fila.ruta)}`
    )
      .then(r => setPartes(diffLines(r.texto, comoTexto(fila.datos))))
      .catch(() => setError('No se pudieron cargar las diferencias.'))
  }, [projectId, fila])
  if (error) return <p className="aemcicd-ai-error">{error}</p>
  if (!partes) return <p className="aemcicd-ai-nota">Cargando…</p>
  let lineas = 0
  return (
    <pre className="aemcicd-ai-zip-diff">
      {partes
        .filter(p => p.added || p.removed)
        .map((p, i) => {
          if (lineas > 300) return null
          const texto = p.value.split('\n').slice(0, 300 - lineas)
          lineas += texto.length
          return (
            <span key={i} className={p.added ? 'mas' : 'menos'}>
              {texto
                .filter((l, j) => l || j < texto.length - 1)
                .map(l => `${p.added ? '+' : '−'} ${l}\n`)
                .join('')}
            </span>
          )
        })}
      {lineas > 300 && '…\n'}
    </pre>
  )
}

export default function ActualizarZip({
  projectId,
  archivo,
  alCancelar,
  alTerminar,
}: {
  projectId: string
  archivo: File
  alCancelar: () => void
  alTerminar: (r: ResultadoActualizacion) => void
}) {
  const { fileTreeData } = useFileTreeData()
  const { setIgnoringExternalUpdates } = useEditorManagerContext()
  const [filas, setFilas] = useState<Fila[] | null>(null)
  const [soloProyecto, setSoloProyecto] = useState<string[]>([])
  const [ignoradas, setIgnoradas] = useState<string[]>([])
  const [elegidas, setElegidas] = useState<Set<string>>(new Set())
  const [abierta, setAbierta] = useState('')
  const [error, setError] = useState('')
  const [progreso, setProgreso] = useState<[number, number] | null>(null)

  useEffect(() => {
    let vigente = true
    ;(async () => {
      try {
        const [zip, huellas] = await Promise.all([
          leerZip(archivo),
          getJSON<Huellas>(`/project/${projectId}/aemcicd-ai/huellas`),
        ])
        const docs = new Map(huellas.documentos.map(d => [d.ruta, d.huella]))
        const bins = new Map(huellas.archivos.map(a => [a.ruta, a.hash]))
        // Un ZIP con todo dentro de una carpeta que no existe en el proyecto
        // (p. ej. «mi-tesis/main.tex»): se compara sin esa carpeta.
        const tops = new Set(zip.entradas.map(e => e.ruta.split('/')[0]))
        const carpetaComun = [...tops][0]
        const existeCarpeta = [...docs.keys(), ...bins.keys()].some(r =>
          r.startsWith(carpetaComun + '/')
        )
        if (
          tops.size === 1 &&
          zip.entradas.every(e => e.ruta.includes('/')) &&
          !existeCarpeta
        )
          for (const e of zip.entradas)
            e.ruta = e.ruta.slice(carpetaComun.length + 1)
        const resultado: Fila[] = []
        for (const e of zip.entradas) {
          if (docs.has(e.ruta)) {
            const igual =
              (await huellaTexto(comoTexto(e.datos))) === docs.get(e.ruta)
            resultado.push({
              ...e,
              tipo: 'doc',
              estado: igual ? 'igual' : 'modificado',
            })
          } else if (bins.has(e.ruta)) {
            const igual = (await hashBlob(e.datos)) === bins.get(e.ruta)
            resultado.push({
              ...e,
              tipo: 'archivo',
              estado: igual ? 'igual' : 'modificado',
            })
          } else resultado.push({ ...e, tipo: null, estado: 'nuevo' })
        }
        resultado.sort((a, b) => a.ruta.localeCompare(b.ruta))
        const enZip = new Set(resultado.map(f => f.ruta))
        if (!vigente) return
        setFilas(resultado)
        setIgnoradas(zip.ignoradas)
        setSoloProyecto(
          [...docs.keys(), ...bins.keys()].filter(r => !enZip.has(r)).sort()
        )
        setElegidas(
          new Set(resultado.filter(f => f.estado !== 'igual').map(f => f.ruta))
        )
      } catch (err) {
        if (!vigente) return
        const datos = (err as { data?: { mensaje?: string } }).data
        setError(
          datos?.mensaje || (err as Error).message || 'No se pudo leer el ZIP.'
        )
      }
    })()
    return () => {
      vigente = false
    }
  }, [archivo, projectId])

  const grupos = useMemo(
    () => ({
      nuevo: filas?.filter(f => f.estado === 'nuevo') ?? [],
      modificado: filas?.filter(f => f.estado === 'modificado') ?? [],
      igual: filas?.filter(f => f.estado === 'igual') ?? [],
    }),
    [filas]
  )

  const alternar = (ruta: string) =>
    setElegidas(s => {
      const n = new Set(s)
      if (n.has(ruta)) n.delete(ruta)
      else n.add(ruta)
      return n
    })

  const actualizar = async () => {
    if (!filas || !fileTreeData) return
    const lista = filas.filter(f => elegidas.has(f.ruta))
    const resultado: ResultadoActualizacion = { actualizados: [], errores: [] }
    // El archivo abierto se reemplaza desde el servidor: sin esto Overleaf avisa «Documento
    // actualizado externamente», como si otra persona lo hubiera cambiado.
    setIgnoringExternalUpdates(true)
    try {
      // Primero los archivos de texto principales: si algo falla a mitad, el documento ya está.
      lista.sort((a, b) => Number(!!b.tipo) - Number(!!a.tipo))
      for (let i = 0; i < lista.length; i++) {
        setProgreso([i + 1, lista.length])
        try {
          await subir(projectId, fileTreeData._id, lista[i])
          resultado.actualizados.push(lista[i].ruta)
        } catch (err) {
          resultado.errores.push({
            ruta: lista[i].ruta,
            motivo: (err as Error).message,
          })
        }
      }
    } finally {
      // Las actualizaciones llegan al editor por el socket unos instantes después.
      window.setTimeout(() => setIgnoringExternalUpdates(false), 5000)
    }
    alTerminar(resultado)
  }

  const fila = (f: Fila) => (
    <li key={f.ruta}>
      <label>
        <input
          type="checkbox"
          checked={elegidas.has(f.ruta)}
          disabled={!!progreso}
          onChange={() => alternar(f.ruta)}
        />{' '}
        <span className="aemcicd-ai-zip-ruta">{f.ruta}</span>
      </label>
      {f.estado === 'modificado' && f.tipo === 'doc' && (
        <OLButton
          size="sm"
          variant="link"
          onClick={() => setAbierta(a => (a === f.ruta ? '' : f.ruta))}
        >
          {abierta === f.ruta ? 'Ocultar' : 'Ver diferencias'}
        </OLButton>
      )}
      {abierta === f.ruta && <Diferencias projectId={projectId} fila={f} />}
    </li>
  )

  return (
    <div
      className="aemcicd-ai-zip"
      role="region"
      aria-label="Actualizar desde ZIP"
    >
      <strong>
        <MaterialIcon type="folder_zip" /> Actualizar desde {archivo.name}
      </strong>
      {error && <p className="aemcicd-ai-error">{error}</p>}
      {!filas && !error && (
        <p className="aemcicd-ai-nota">Comparando con el proyecto…</p>
      )}
      {filas && (
        <>
          <p className="aemcicd-ai-nota">
            Se reemplazan los archivos marcados. No se borra nada, y la versión
            anterior queda en el Historial.
          </p>
          {grupos.modificado.length > 0 && (
            <>
              <h6>Modificados ({grupos.modificado.length})</h6>
              <ul>{grupos.modificado.map(fila)}</ul>
            </>
          )}
          {grupos.nuevo.length > 0 && (
            <>
              <h6>Nuevos ({grupos.nuevo.length})</h6>
              <ul>{grupos.nuevo.map(fila)}</ul>
            </>
          )}
          {grupos.igual.length > 0 && (
            <details>
              <summary>Iguales, no se tocan ({grupos.igual.length})</summary>
              <ul>
                {grupos.igual.map(f => (
                  <li key={f.ruta}>{f.ruta}</li>
                ))}
              </ul>
            </details>
          )}
          {soloProyecto.length > 0 && (
            <details>
              <summary>
                Solo en el proyecto, se conservan ({soloProyecto.length})
              </summary>
              <ul>
                {soloProyecto.map(r => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
            </details>
          )}
          {ignoradas.length > 0 && (
            <details>
              <summary>Ignorados del ZIP ({ignoradas.length})</summary>
              <p className="aemcicd-ai-nota">
                Archivos auxiliares de compilación o de sistema (.aux, .log,
                __MACOSX…), que Overleaf no importa.
              </p>
              <ul>
                {ignoradas.slice(0, 200).map(r => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
            </details>
          )}
          {grupos.nuevo.length + grupos.modificado.length === 0 && (
            <p>El proyecto ya está igual que el ZIP.</p>
          )}
        </>
      )}
      {progreso && (
        <p role="status">
          Subiendo {progreso[0]} de {progreso[1]}…
        </p>
      )}
      <div className="aemcicd-ai-botones">
        {filas && elegidas.size > 0 && (
          <OLButton
            size="sm"
            variant="primary"
            disabled={!!progreso}
            onClick={actualizar}
          >
            Actualizar {elegidas.size}{' '}
            {elegidas.size === 1 ? 'archivo' : 'archivos'}
          </OLButton>
        )}
        <OLButton
          size="sm"
          variant="secondary"
          disabled={!!progreso}
          onClick={alCancelar}
        >
          Cancelar
        </OLButton>
      </div>
    </div>
  )
}

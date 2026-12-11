// Prueba en Overleaf completo: «Actualizar desde ZIP» con el ZIP real que descarga Overleaf.
// Uso: CORREO=… CLAVE=… node zip-overleaf.cjs <carpeta> (Overleaf en http://localhost:8080,
// cuenta ficticia). Necesita zip y unzip.
const { chromium } = require('playwright')
const { execSync } = require('child_process')
const fs = require('fs')
const OUT = process.argv[2],
  CORREO = process.env.CORREO,
  CLAVE = process.env.CLAVE
const sh = c => execSync(c, { stdio: ['ignore', 'pipe', 'pipe'] }).toString()
;(async () => {
  const b = await chromium.launch()
  const ctx = await b.newContext({
    viewport: { width: 1400, height: 900 },
    locale: 'es-EC',
    acceptDownloads: true,
  })
  const p = await ctx.newPage()
  const errores = []
  p.on('pageerror', e => errores.push(e.message))
  await p.goto('http://localhost:8080/login')
  await p.fill('input[name=email]', CORREO)
  await p.fill('input[name=password]', CLAVE)
  await p.click('button[type=submit]')
  await p.waitForURL('**/project')
  const pid = await p.evaluate(async () => {
    const t = document.querySelector('meta[name="ol-csrfToken"]').content
    const r = await fetch('/project/new', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Csrf-Token': t },
      body: JSON.stringify({
        projectName: 'zip-prueba-' + Date.now(),
        template: 'example',
      }),
    })
    return (await r.json()).project_id
  })
  console.log('proyecto', pid)
  await p.goto(`http://localhost:8080/project/${pid}`)
  await p.waitForSelector('.cm-content', { timeout: 60000 })
  await p.waitForTimeout(3000)
  for (let i = 0; i < 4 && (await p.locator('[role=dialog]').count()); i++) {
    console.log(
      'cerrando diálogo:',
      (await p.locator('[role=dialog]').first().innerText())
        .slice(0, 80)
        .replace(/\n/g, ' ')
    )
    const cerrar = p.locator(
      '[role=dialog] button[aria-label="Close"], [role=dialog] button[aria-label="Cerrar"]'
    )
    if (await cerrar.count()) await cerrar.first().click()
    else await p.keyboard.press('Escape')
    await p.waitForTimeout(800)
  }
  // ZIP real de Overleaf, modificado: main.tex cambia, img/prueba.png nueva, el resto igual.
  const zipOrig = await p.evaluate(async pid => {
    const r = await fetch(`/project/${pid}/download/zip`)
    return Array.from(new Uint8Array(await r.arrayBuffer()))
  }, pid)
  const dir = OUT + '/zip'
  sh(`rm -rf ${dir} && mkdir -p ${dir}/x`)
  fs.writeFileSync(dir + '/orig.zip', Buffer.from(zipOrig))
  sh(`cd ${dir}/x && unzip -q ../orig.zip`)
  console.log(
    'archivos del ZIP de Overleaf:',
    sh(`cd ${dir}/x && find . -type f | sort`).trim().split('\n').join(' ')
  )
  const main = fs
    .readFileSync(dir + '/x/main.tex', 'utf8')
    .replace(/\n/g, '\r\n')
  fs.writeFileSync(
    dir + '/x/main.tex',
    main.replace('\\section{Introduction}', '\\section{Introducción desde ZIP}')
  )
  fs.mkdirSync(dir + '/x/img')
  fs.writeFileSync(
    dir + '/x/img/prueba.png',
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWZkAAAAASUVORK5CYII=',
      'base64'
    )
  )
  fs.writeFileSync(dir + '/x/main.aux', 'auxiliar')
  sh(`cd ${dir}/x && zip -qr ../nuevo.zip .`)
  // Panel de IA
  await p.getByRole('tab', { name: 'Asistente de IA', exact: true }).click()
  await p.waitForTimeout(1000)
  const activar = p.getByRole('button', { name: 'Activar la IA' })
  if (await activar.count()) {
    await activar.click()
    await p.waitForTimeout(1500)
  }
  await p.setInputFiles(
    'input[aria-label="Foto o PDF a LaTeX"]',
    dir + '/nuevo.zip'
  )
  await p.waitForSelector('.aemcicd-ai-zip', { timeout: 30000 })
  await p.waitForFunction(
    () =>
      !/Comparando/.test(
        document.querySelector('.aemcicd-ai-zip')?.innerText || ''
      ),
    null,
    { timeout: 30000 }
  )
  console.log(
    'lista:',
    (await p.locator('.aemcicd-ai-zip').innerText()).replace(/\n+/g, ' | ')
  )
  const ver = p.getByRole('button', { name: 'Ver diferencias' })
  if (await ver.count()) {
    await ver.first().click()
    await p.locator('.aemcicd-ai-zip-diff').waitFor()
  }
  await p.screenshot({ path: OUT + '/zip-1-lista.png' })
  const actualizar = p.getByRole('button', {
    name: /^Actualizar \d+ archivos?$/,
  })
  console.log('botón:', await actualizar.innerText())
  await actualizar.click()
  await p.waitForFunction(
    () =>
      /Proyecto actualizado|Revisa el costo|Confirma el costo|Consultar con este costo|No se pudieron/.test(
        document.querySelector('.aemcicd-ai-panel')?.innerText || ''
      ),
    null,
    { timeout: 60000 }
  )
  await p.waitForTimeout(12000)
  console.log(
    'tras actualizar:',
    (await p.locator('.aemcicd-ai-formulario').innerText())
      .replace(/\n+/g, ' | ')
      .slice(0, 600)
  )
  await p.screenshot({ path: OUT + '/zip-2-actualizado.png' })
  for (const d of await p.locator('[role=dialog]').all())
    console.log(
      'DIÁLOGO tras actualizar:',
      (await d.innerText()).slice(0, 300).replace(/\n+/g, ' | ')
    )
  const texto = await p.evaluate(() =>
    document.querySelector('.cm-content').cmView.view.state.doc.toString()
  )
  console.log(
    'editor tiene el cambio:',
    texto.includes('Introducción desde ZIP'),
    '| CRLF en el editor:',
    texto.includes('\r')
  )
  const arbol = await p.evaluate(async pid => {
    const r = await fetch(`/project/${pid}/entities`)
    return r.json()
  }, pid)
  console.log('entidades:', JSON.stringify(arbol.entities.map(e => e.path)))
  const hist = await p.evaluate(async pid => {
    const r = await fetch(`/project/${pid}/updates?min_count=10`)
    return r.ok ? r.json() : r.status
  }, pid)
  console.log(
    'historial (últimas):',
    JSON.stringify(
      (hist.updates || [])
        .slice(0, 2)
        .map(u => ({
          paths: u.pathnames,
          ops: (u.project_ops || []).map(o => Object.keys(o)),
        }))
    )
  )
  // Volver a subir el mismo ZIP: ahora todo debe salir igual
  await p.setInputFiles(
    'input[aria-label="Foto o PDF a LaTeX"]',
    dir + '/nuevo.zip'
  )
  await p.waitForFunction(
    () =>
      /Iguales|ya está igual/.test(
        document.querySelector('.aemcicd-ai-zip')?.innerText || ''
      ),
    null,
    { timeout: 30000 }
  )
  console.log(
    'segunda vez:',
    (await p.locator('.aemcicd-ai-zip').innerText())
      .replace(/\n+/g, ' | ')
      .slice(0, 300)
  )
  for (const d of await p.locator('[role=dialog]').all())
    console.log(
      'DIÁLOGO al final:',
      (await d.innerText()).slice(0, 300).replace(/\n+/g, ' | ')
    )
  await p.screenshot({ path: OUT + '/zip-3-final.png' })
  console.log('errores JS:', errores.join(' | ') || 'ninguno')
  await b.close()
})().catch(e => {
  console.error(e)
  process.exit(1)
})

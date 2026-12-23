import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import assert from 'node:assert/strict'

const binaries = process.argv.slice(2).map((path) => resolve(path))
assert(binaries.length > 0, 'Pass one or more release CLI binaries')
const repeats = Number(process.env.BENCH_REPEATS ?? 5)
assert(Number.isInteger(repeats) && repeats > 0, 'BENCH_REPEATS must be a positive integer')
const dir = mkdtempSync(join(tmpdir(), 'stencil-sweep-perf-'))
const circles = Array.from({ length: 24 }, (_, i) =>
  `<circle cx="${20 + (i % 6) * 32}" cy="${20 + Math.floor(i / 6) * 32}" r="9"/>`).join('')
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="136"><rect width="200" height="136" fill="white"/><g fill="black">${circles}</g></svg>`

function outputs(folder) {
  const names = readdirSync(folder).filter((name) => name.endsWith('.stl'))
  assert.equal(names.length, 1)
  const bytes = readFileSync(join(folder, names[0]))
  assert(bytes.length > 84)
  assert.equal(bytes.length, 84 + 50 * bytes.readUInt32LE(80))
  const report = JSON.parse(readFileSync(join(folder, 'report.json')))
  assert.equal(report.timing.length, 4)
  assert(!report.findings.some((f) => f.level === 'error'))
  return { bytes, report }
}

try {
  const samples = []
  for (const resolution of [180, 2000]) {
    const project = join(dir, `${resolution}.json`)
    writeFileSync(project, JSON.stringify({
      images: { picture: { base64: Buffer.from(svg).toString('base64') } },
      graph: {
        nodes: [
          { id: 'src', type: 'source', params: { image_id: 'picture', resolution } },
          { id: 'thr', type: 'threshold', params: {} },
          { id: 'st', type: 'stencil', params: { width_mm: 100, thickness_mm: 2 } },
          { id: 'br', type: 'bridges', params: {} },
        ],
        edges: [
          { from: ['src', 'image'], to: ['thr', 'image'] },
          { from: ['thr', 'mask'], to: ['st', 'mask'] },
          { from: ['st', 'solid'], to: ['br', 'body'] },
        ],
      },
    }))
    for (const [target, values] of [
      ['st.width_mm', [90, 100, 110]],
      ['br.bridge_mm', [1, 2, 3]],
      ['src.resolution', [resolution, resolution - 1, resolution - 2]],
    ]) {
      const references = values.map((value, i) => {
        const out = join(dir, `reference-${i}.stl`)
        const report = join(dir, `reference-${i}.json`)
        execFileSync(binaries[0], ['--project', project, '--threads', '1',
          '--set', `${target}=${value}`, '-o', out, '--report-file', report], { stdio: 'pipe' })
        return { bytes: readFileSync(out), report: JSON.parse(readFileSync(report)) }
      })
      for (let iteration = 0; iteration < repeats; iteration++) {
        for (const binary of iteration % 2 ? [...binaries].reverse() : binaries) {
          const out = join(dir, 'runs')
          const start = performance.now()
          execFileSync(binary, ['--project', project, '--threads', '1',
            '--sweep', `${target}=${values.join(',')}`, '-o', out], { stdio: 'pipe' })
          const wallMs = performance.now() - start
          const rows = readFileSync(join(out, 'summary.csv'), 'utf8').trim().split('\n')
          assert.equal(rows.length, 4)
          let nodeMs = 0
          let hits = 0
          const nodes = []
          rows.slice(1).forEach((row, i) => {
            const [name, status] = row.split(',')
            assert.equal(status, 'ok')
            const { bytes, report } = outputs(join(out, name))
            assert.deepEqual(bytes, references[i].bytes)
            for (const key of ['verdict', 'findings', 'metrics']) {
              assert.deepEqual(report[key], references[i].report[key])
            }
            for (const timing of report.timing) {
              nodeMs += timing.ms
              hits += Number(timing.cached)
              nodes.push({ run: i, ...timing })
            }
          })
          samples.push({ binary, resolution, target, iteration, wallMs, nodeMs, hits, nodes })
          rmSync(out, { recursive: true })
        }
      }
    }
  }
  console.log(JSON.stringify({ repeats, samples }, null, 2))
} finally {
  rmSync(dir, { recursive: true, force: true })
}

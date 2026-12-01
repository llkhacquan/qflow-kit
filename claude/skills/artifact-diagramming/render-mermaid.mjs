import { readFileSync, writeFileSync } from 'node:fs'
import { renderMermaidSVG } from 'beautiful-mermaid'

const [src, out] = process.argv.slice(2)
const light = { bg: '#ffffff', fg: '#1b1f27', line: '#9aa1ab', accent: '#2f5fa7' }
const dark = { bg: '#191d25', fg: '#e3e7ee', line: '#6b717b', accent: '#8fb3ee' }
const vars = (c) => Object.entries(c).map(([k, v]) => `--${k}:${v}`).join(';')

const svg = renderMermaidSVG(readFileSync(src, 'utf8'), { ...light, transparent: true })
// the inline style attr would beat the dark media query, so the colors move into a <style>
const themed = svg.replace(/^(<svg[^>]*?) style="[^"]*"([^>]*>)/, (_, head, tail) =>
  `${head}${tail}\n<style>svg{${vars(light)}} @media (prefers-color-scheme: dark){svg{${vars(dark)}}}</style>`)
if (themed === svg) throw new Error('render-mermaid: svg root has no style attr to replace')
writeFileSync(out, themed)

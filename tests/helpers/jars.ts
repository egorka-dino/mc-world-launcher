import { storedZip } from './storedZip'

/** JARs with only what the launcher reads in them. */
export const modJar = (id: string, more: Record<string, unknown> = {}, files: Record<string, string | Buffer> = {}): Buffer =>
  storedZip({ 'fabric.mod.json': JSON.stringify({ schemaVersion: 1, id, version: '1.0', name: `Мод ${id}`, ...more }), ...files })
export const pluginJar = (name: string, more = '', files: Record<string, string | Buffer> = {}): Buffer =>
  storedZip({ 'plugin.yml': `name: ${name}\nversion: '1.0'\nmain: a.B\n${more}`, ...files })

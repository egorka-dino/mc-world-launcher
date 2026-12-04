import { contextBridge } from 'electron'

// Stub (S00). S11 replaces this with the typed LauncherBridge from @shared/ipc.
contextBridge.exposeInMainWorld('launcher', Object.freeze({ stub: true }))

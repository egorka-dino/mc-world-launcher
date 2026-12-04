import { contextBridge, ipcRenderer } from 'electron'
import { createBridge } from './bridge'

// Exactly the typed LauncherBridge; ipcRenderer itself is never exposed.
contextBridge.exposeInMainWorld('launcher', createBridge(ipcRenderer as never))

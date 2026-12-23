import { createRoot } from 'react-dom/client'
import { App } from './app.js'
import '@fontsource-variable/figtree'
import '@fontsource-variable/jetbrains-mono'
import './cera/cores.css'
import './cera/tema.css'
import './styles.css'
import './phone.css'

const root = document.getElementById('root')
if (root) createRoot(root).render(<App />)

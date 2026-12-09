import { useState } from 'react'
import { applyTheme, getTheme, type Theme } from './theme'

export function ThemeSelect() {
  const [t, setT] = useState<Theme>(getTheme)
  return (
    <select
      aria-label="Theme"
      value={t}
      style={{ width: 'auto' }}
      onChange={(e) => {
        const v = e.target.value as Theme
        setT(v)
        applyTheme(v)
      }}
    >
      <option value="system">Theme: Auto</option>
      <option value="light">Light</option>
      <option value="dark">Dark</option>
    </select>
  )
}

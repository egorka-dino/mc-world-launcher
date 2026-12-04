import { describe, expect, it } from 'vitest'
import { ERROR_CODES, publicError } from '@shared/errors'
import { errorsRu, ru } from '@renderer/i18n/ru'
import { errorCopy, t } from '@renderer/i18n/t'
import design from '../../../docs/DESIGN.md?raw'

describe('Russian copy', () => {
  it('covers the documented primary UI keys and every public error', () => {
    const copy = design.split('## 6. Copy')[1]?.split('### 6.3')[0] ?? ''
    const keys = [...copy.matchAll(/^\| `([a-z][\w.]+)` \|/gm)].map((match) => match[1])
    expect(keys.length).toBeGreaterThan(60)
    expect(Object.keys(ru)).toEqual(expect.arrayContaining(keys))
    for (const value of Object.values(ru)) expect(value.trim()).not.toBe('')
    expect(Object.keys(errorsRu).sort()).toEqual([...ERROR_CODES].sort())
    for (const code of ERROR_CODES) {
      const { title, hint } = errorCopy(publicError(code))
      expect(title).not.toBe('')
      expect(hint).not.toBe('')
    }
  })

  it('interpolates with the provided values', () => {
    expect(t('settings.memoryHint', { total: 16, rec: 4 })).toBe('В компьютере 16 ГБ. Рекомендуем 4 ГБ.')
    expect(errorCopy(publicError('JAVA_WRONG_VERSION', { required: 21, found: 17 })).title).toBe(
      'Нужна Java 21, а выбрана Java 17',
    )
  })
})

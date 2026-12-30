import { toast } from 'sonner'
import { t } from '../i18n/t'

export async function copyText(text: string, done = t('friends.copied')) {
  try {
    await navigator.clipboard.writeText(text)
    toast.success(done)
  } catch {
    toast.error(t('copy.failed'))
  }
}

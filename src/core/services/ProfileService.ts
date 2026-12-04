import { LauncherError } from '@shared/errors'
import type { Profile } from '@shared/session'
import { usernameSchema } from '@shared/settings'
import type { ProfileService, SettingsService } from './types'

/** The player's nickname, stored inside settings (spec FR-01). */
export class ProfileServiceImpl implements ProfileService {
  constructor(private readonly settings: SettingsService) {}

  get(): Profile {
    return { username: this.settings.get().profile.username }
  }

  setUsername(name: string): Profile {
    if (!usernameSchema.safeParse(name).success) throw new LauncherError('NICKNAME_INVALID')
    return { username: this.settings.update({ profile: { username: name } }).profile.username }
  }
}

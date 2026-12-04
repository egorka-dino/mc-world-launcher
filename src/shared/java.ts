/** CPU architectures the launcher distinguishes. `other` is anything it cannot run Minecraft on. */
export type CpuArch = 'arm64' | 'x64' | 'other'

/** Result of running `java -XshowSettings:properties -version`. */
export interface JavaProbe {
  /** Absolute path of the java executable that was probed. */
  path: string
  /** `java.version` property, e.g. `21.0.13`. */
  version: string
  /** Major version, e.g. `21`. */
  major: number
  arch: CpuArch
  vendor?: string
  /** Where the launcher found it: its own downloaded runtime or somewhere on this computer. Set by `JavaService.detect()`. */
  origin?: 'managed' | 'system'
}

export type JavaSource = 'managed' | 'system' | 'custom'

export interface ResolvedJava extends JavaProbe {
  source: JavaSource
}

/** Mojang runtime component and Java major version a Minecraft version requires, e.g. `java-runtime-delta` / 21. */
export interface JavaRequirement {
  component: string
  major: number
}

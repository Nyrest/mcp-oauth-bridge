import { Check, Globe, Monitor, Moon, Sun } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useTheme } from '@/lib/theme'
import * as m from '@/paraglide/messages.js'
import { getLocale, isLocale, locales, setLocale } from '@/paraglide/runtime.js'
import type { Locale } from '@/paraglide/runtime.js'

const names = {
  en: m.common_language_en,
  'zh-CN': m.common_language_zh_cn,
  'zh-TW': m.common_language_zh_tw,
  ja: m.common_language_ja,
  ko: m.common_language_ko,
  es: m.common_language_es,
  fr: m.common_language_fr,
  de: m.common_language_de,
  'pt-BR': m.common_language_pt_br,
  ru: m.common_language_ru,
} satisfies Record<Locale, () => string>

export function LanguagePicker({ compact = false }: { compact?: boolean }) {
  const locale = getLocale()
  return (
    <Select
      value={locale}
      onValueChange={(value) => {
        if (isLocale(value)) {
          void setLocale(value)
        }
      }}
    >
      <SelectTrigger aria-label={m.common_language()} className={compact ? 'compact-language' : ''}>
        <Globe />
        <SelectValue>{names[locale]()}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {locales.map((item) => (
          <SelectItem lang={item} value={item} key={item}>
            {names[item]()}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

const themes = [
  ['light', m.common_light, Sun],
  ['dark', m.common_dark, Moon],
  ['system', m.common_system, Monitor],
] as const

export function ThemeMenu() {
  const { theme, change } = useTheme()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label={m.common_theme()}>
          <Sun className="dark:hidden" />
          <Moon className="hidden dark:block" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {themes.map(([value, label, Icon]) => (
          <DropdownMenuItem key={value} onSelect={() => change(value)}>
            <Icon />
            {label()}
            {theme === value && <Check className="ms-auto" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function ThemePicker() {
  const { theme, change } = useTheme()
  return (
    <ToggleGroup
      type="single"
      value={theme}
      onValueChange={(value) => {
        if (value === 'light' || value === 'dark' || value === 'system') {
          change(value)
        }
      }}
      aria-label={m.common_theme()}
      className="grid w-full max-w-[392px] grid-cols-3 gap-3 sm:gap-4"
    >
      {themes.map(([value, label]) => (
        <ToggleGroupItem key={value} value={value} className="theme-tile">
          <span aria-hidden className="preview" data-preview={value}>
            <i />
            <i />
            <i />
            <i />
          </span>
          <span>{label()}</span>
          {value === theme && (
            <span className="absolute end-0 top-0 grid size-5 place-items-center bg-signal text-on-signal">
              <Check className="size-4" />
            </span>
          )}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}

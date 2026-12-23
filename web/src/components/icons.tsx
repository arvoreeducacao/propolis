import {
  AlarmIcon,
  ArchiveIcon,
  ArrowBendDownRightIcon,
  ArrowBendUpRightIcon,
  ArrowCounterClockwiseIcon,
  ArrowRightIcon,
  AtIcon,
  BellIcon,
  BuildingsIcon,
  CalendarIcon,
  CaretDownIcon,
  CaretLeftIcon,
  CaretRightIcon,
  CaretUpIcon,
  ChatCircleIcon,
  CheckCircleIcon,
  CheckIcon,
  ClipboardIcon,
  ClockIcon,
  CopyIcon,
  DotsSixVerticalIcon,
  DotsThreeIcon,
  FileTextIcon,
  FlagIcon,
  GearIcon,
  GitPullRequestIcon,
  GlobeIcon,
  HashIcon,
  HexagonIcon,
  HourglassIcon,
  ImageIcon,
  LinkIcon,
  ListIcon,
  LockIcon,
  MagnifyingGlassIcon,
  MonitorIcon,
  MoonIcon,
  PaperclipIcon,
  PaperPlaneRightIcon,
  type Icon as PhosphorIcon,
  PlugIcon,
  PlusIcon,
  QuestionIcon,
  RobotIcon,
  RowsIcon,
  SignOutIcon,
  SlidersHorizontalIcon,
  SmileyIcon,
  SparkleIcon,
  SquaresFourIcon,
  SunIcon,
  TagIcon,
  TerminalIcon,
  TextTIcon,
  TrashIcon,
  UserCircleIcon,
  UserIcon,
  WarningIcon,
  XIcon,
} from '@phosphor-icons/react'

const icons = {
  plus: PlusIcon,
  user: UserIcon,
  archive: ArchiveIcon,
  calendar: CalendarIcon,
  hash: HashIcon,
  slack: HashIcon,
  'caret-right': CaretRightIcon,
  'caret-left': CaretLeftIcon,
  'caret-down': CaretDownIcon,
  'caret-up': CaretUpIcon,
  gear: GearIcon,
  search: MagnifyingGlassIcon,
  rows: RowsIcon,
  robot: RobotIcon,
  chat: ChatCircleIcon,
  check: CheckIcon,
  'check-circle': CheckCircleIcon,
  x: XIcon,
  copy: CopyIcon,
  'arrow-right': ArrowRightIcon,
  'bend-up-right': ArrowBendUpRightIcon,
  'bend-down-right': ArrowBendDownRightIcon,
  file: FileTextIcon,
  paperclip: PaperclipIcon,
  pr: GitPullRequestIcon,
  plug: PlugIcon,
  clock: ClockIcon,
  clipboard: ClipboardIcon,
  hexagon: HexagonIcon,
  'paper-plane': PaperPlaneRightIcon,
  at: AtIcon,
  'user-circle': UserCircleIcon,
  lock: LockIcon,
  alarm: AlarmIcon,
  bell: BellIcon,
  hourglass: HourglassIcon,
  question: QuestionIcon,
  squares: SquaresFourIcon,
  buildings: BuildingsIcon,
  tag: TagIcon,
  grip: DotsSixVerticalIcon,
  terminal: TerminalIcon,
  trash: TrashIcon,
  sun: SunIcon,
  moon: MoonIcon,
  monitor: MonitorIcon,
  dots: DotsThreeIcon,
  smiley: SmileyIcon,
  sparkle: SparkleIcon,
  link: LinkIcon,
  globe: GlobeIcon,
  image: ImageIcon,
  'sign-out': SignOutIcon,
  sliders: SlidersHorizontalIcon,
  undo: ArrowCounterClockwiseIcon,
  list: ListIcon,
  text: TextTIcon,
  flag: FlagIcon,
  warning: WarningIcon,
} satisfies Record<string, PhosphorIcon>

export type IconName = keyof typeof icons | 'google' | 'slack-logo'

const brands: Record<'google' | 'slack-logo', string> = {
  google:
    'M12.48 10.92v3.28h7.84c-.24 1.84-.853 3.187-1.787 4.133-1.147 1.147-2.933 2.4-6.053 2.4-4.827 0-8.6-3.893-8.6-8.72s3.773-8.72 8.6-8.72c2.6 0 4.507 1.027 5.907 2.347l2.307-2.307C18.747 1.44 16.133 0 12.48 0 5.867 0 .307 5.387.307 12s5.56 12 12.173 12c3.573 0 6.267-1.173 8.373-3.36 2.16-2.16 2.84-5.213 2.84-7.667 0-.76-.053-1.467-.173-2.053H12.48z',
  'slack-logo':
    'M5.042 15.165a2.528 2.528 0 0 1-2.52 2.523A2.528 2.528 0 0 1 0 15.165a2.527 2.527 0 0 1 2.522-2.52h2.52v2.52zm1.271 0a2.527 2.527 0 0 1 2.521-2.52 2.527 2.527 0 0 1 2.521 2.52v6.313A2.528 2.528 0 0 1 8.834 24a2.528 2.528 0 0 1-2.521-2.522v-6.313zM8.834 5.042a2.528 2.528 0 0 1-2.521-2.52A2.528 2.528 0 0 1 8.834 0a2.528 2.528 0 0 1 2.521 2.522v2.52H8.834zm0 1.271a2.528 2.528 0 0 1 2.521 2.521 2.528 2.528 0 0 1-2.521 2.521H2.522A2.528 2.528 0 0 1 0 8.834a2.528 2.528 0 0 1 2.522-2.521h6.312zm10.122 2.521a2.528 2.528 0 0 1 2.522-2.521A2.528 2.528 0 0 1 24 8.834a2.528 2.528 0 0 1-2.522 2.521h-2.522V8.834zm-1.268 0a2.528 2.528 0 0 1-2.523 2.521 2.527 2.527 0 0 1-2.52-2.521V2.522A2.527 2.527 0 0 1 15.165 0a2.528 2.528 0 0 1 2.523 2.522v6.312zm-2.523 10.122a2.528 2.528 0 0 1 2.523 2.522A2.528 2.528 0 0 1 15.165 24a2.527 2.527 0 0 1-2.52-2.522v-2.522h2.52zm0-1.268a2.527 2.527 0 0 1-2.52-2.523 2.526 2.526 0 0 1 2.52-2.52h6.313A2.527 2.527 0 0 1 24 15.165a2.528 2.528 0 0 1-2.522 2.523h-6.313z',
}

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  if (name === 'google' || name === 'slack-logo') {
    return (
      <svg
        className="icon"
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="currentColor"
        aria-hidden="true"
      >
        <path d={brands[name]} />
      </svg>
    )
  }
  const Glyph = icons[name]
  return <Glyph className="icon" size={size} weight="bold" aria-hidden="true" />
}

const LOGO = {
  regular: {
    transform: 'translate(13.35 13.35) scale(.733)',
    line: 'M33 48L45 61L65 38C84 17 68 13 50 13C29 13 13 29 13 50C13 71 29 87 50 87C67 87 81 77 85.5 62',
    width: 9,
    dot: { cx: 83.5, cy: 41, r: 10.5 },
  },
  small: {
    transform: 'translate(9.5 9.5) scale(.81)',
    line: 'M32 48L45 62L64 39C84 15 68 11 50 11C28 11 11 28 11 50C11 72 28 89 50 89C66 89 79 80 85.5 68',
    width: 11.5,
    dot: { cx: 84, cy: 43, r: 13 },
  },
}

const SMALL_LOGO_BELOW = 32

export function Logo({ size = 22 }: { size?: number }) {
  const drawing = size < SMALL_LOGO_BELOW ? LOGO.small : LOGO.regular
  return (
    <svg className="logo" width={size} height={size} viewBox="0 0 100 100" aria-hidden="true">
      <rect width="100" height="100" rx="30" fill="var(--logo-tile)" />
      <g transform={drawing.transform}>
        <path
          d={drawing.line}
          fill="none"
          stroke="var(--logo-line)"
          strokeWidth={drawing.width}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle {...drawing.dot} fill="var(--logo-dot)" />
      </g>
    </svg>
  )
}

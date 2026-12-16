import React from 'react';
import type { Icon, IconWeight } from '@phosphor-icons/react/lib';
import { ArrowClockwiseIcon } from '@phosphor-icons/react/ArrowClockwise';
import { ArrowCounterClockwiseIcon } from '@phosphor-icons/react/ArrowCounterClockwise';
import { ArrowElbowDownRightIcon } from '@phosphor-icons/react/ArrowElbowDownRight';
import { ArrowLeftIcon } from '@phosphor-icons/react/ArrowLeft';
import { ArrowRightIcon } from '@phosphor-icons/react/ArrowRight';
import { ArrowsClockwiseIcon } from '@phosphor-icons/react/ArrowsClockwise';
import { ArrowsInLineVerticalIcon } from '@phosphor-icons/react/ArrowsInLineVertical';
import { ArrowsInSimpleIcon } from '@phosphor-icons/react/ArrowsInSimple';
import { ArrowsOutLineVerticalIcon } from '@phosphor-icons/react/ArrowsOutLineVertical';
import { ArrowsOutSimpleIcon } from '@phosphor-icons/react/ArrowsOutSimple';
import { ArrowSquareOutIcon } from '@phosphor-icons/react/ArrowSquareOut';
import { ArrowUpRightIcon } from '@phosphor-icons/react/ArrowUpRight';
import { ArrowUUpLeftIcon } from '@phosphor-icons/react/ArrowUUpLeft';
import { ArrowUUpRightIcon } from '@phosphor-icons/react/ArrowUUpRight';
import { BookmarkSimpleIcon } from '@phosphor-icons/react/BookmarkSimple';
import { BookOpenTextIcon } from '@phosphor-icons/react/BookOpenText';
import { CalendarBlankIcon } from '@phosphor-icons/react/CalendarBlank';
import { CaretDownIcon } from '@phosphor-icons/react/CaretDown';
import { CaretLeftIcon } from '@phosphor-icons/react/CaretLeft';
import { CaretRightIcon } from '@phosphor-icons/react/CaretRight';
import { CaretUpIcon } from '@phosphor-icons/react/CaretUp';
import { CheckCircleIcon } from '@phosphor-icons/react/CheckCircle';
import { CheckIcon } from '@phosphor-icons/react/Check';
import { CircleNotchIcon } from '@phosphor-icons/react/CircleNotch';
import { ClockCounterClockwiseIcon } from '@phosphor-icons/react/ClockCounterClockwise';
import { ClockIcon } from '@phosphor-icons/react/Clock';
import { CloudArrowUpIcon } from '@phosphor-icons/react/CloudArrowUp';
import { CoffeeIcon } from '@phosphor-icons/react/Coffee';
import { CopySimpleIcon } from '@phosphor-icons/react/CopySimple';
import { CpuIcon } from '@phosphor-icons/react/Cpu';
import { DotsThreeVerticalIcon } from '@phosphor-icons/react/DotsThreeVertical';
import { EraserIcon } from '@phosphor-icons/react/Eraser';
import { EyeIcon } from '@phosphor-icons/react/Eye';
import { EyeSlashIcon } from '@phosphor-icons/react/EyeSlash';
import { FileTextIcon } from '@phosphor-icons/react/FileText';
import { FileXIcon } from '@phosphor-icons/react/FileX';
import { FolderIcon } from '@phosphor-icons/react/Folder';
import { FolderOpenIcon } from '@phosphor-icons/react/FolderOpen';
import { GearSixIcon } from '@phosphor-icons/react/GearSix';
import { GlobeIcon } from '@phosphor-icons/react/Globe';
import { GraduationCapIcon } from '@phosphor-icons/react/GraduationCap';
import { HandIcon } from '@phosphor-icons/react/Hand';
import { HardDriveIcon } from '@phosphor-icons/react/HardDrive';
import { HeadphonesIcon } from '@phosphor-icons/react/Headphones';
import { HighlighterIcon } from '@phosphor-icons/react/Highlighter';
import { InfoIcon } from '@phosphor-icons/react/Info';
import { KeyIcon } from '@phosphor-icons/react/Key';
import { LightningIcon } from '@phosphor-icons/react/Lightning';
import { ListBulletsIcon } from '@phosphor-icons/react/ListBullets';
import { ListNumbersIcon } from '@phosphor-icons/react/ListNumbers';
import { MagnifyingGlassIcon } from '@phosphor-icons/react/MagnifyingGlass';
import { MagnifyingGlassMinusIcon } from '@phosphor-icons/react/MagnifyingGlassMinus';
import { MagnifyingGlassPlusIcon } from '@phosphor-icons/react/MagnifyingGlassPlus';
import { MapPinIcon } from '@phosphor-icons/react/MapPin';
import { MedalIcon } from '@phosphor-icons/react/Medal';
import { MinusIcon } from '@phosphor-icons/react/Minus';
import { MonitorArrowUpIcon } from '@phosphor-icons/react/MonitorArrowUp';
import { MonitorIcon } from '@phosphor-icons/react/Monitor';
import { MoonStarsIcon } from '@phosphor-icons/react/MoonStars';
import { NotePencilIcon } from '@phosphor-icons/react/NotePencil';
import { PauseIcon } from '@phosphor-icons/react/Pause';
import { PencilSimpleIcon } from '@phosphor-icons/react/PencilSimple';
import { PenNibIcon } from '@phosphor-icons/react/PenNib';
import { PlayIcon } from '@phosphor-icons/react/Play';
import { PlusIcon } from '@phosphor-icons/react/Plus';
import { ShieldCheckIcon } from '@phosphor-icons/react/ShieldCheck';
import { SidebarSimpleIcon } from '@phosphor-icons/react/SidebarSimple';
import { SkipBackIcon } from '@phosphor-icons/react/SkipBack';
import { SkipForwardIcon } from '@phosphor-icons/react/SkipForward';
import { SlidersHorizontalIcon } from '@phosphor-icons/react/SlidersHorizontal';
import { SparkleIcon } from '@phosphor-icons/react/Sparkle';
import { SquaresFourIcon } from '@phosphor-icons/react/SquaresFour';
import { SunIcon } from '@phosphor-icons/react/Sun';
import { TagIcon } from '@phosphor-icons/react/Tag';
import { TargetIcon } from '@phosphor-icons/react/Target';
import { TextAaIcon } from '@phosphor-icons/react/TextAa';
import { TextAlignLeftIcon } from '@phosphor-icons/react/TextAlignLeft';
import { TimerIcon } from '@phosphor-icons/react/Timer';
import { TrashIcon } from '@phosphor-icons/react/Trash';
import { TreeStructureIcon } from '@phosphor-icons/react/TreeStructure';
import { WarningCircleIcon } from '@phosphor-icons/react/WarningCircle';
import { WifiSlashIcon } from '@phosphor-icons/react/WifiSlash';
import { XCircleIcon } from '@phosphor-icons/react/XCircle';
import { XIcon } from '@phosphor-icons/react/X';
import './AnimatedIcons.css';

export interface BoodfyIconProps {
  size?: number;
  color?: string;
  weight?: IconWeight;
  /** Semantic convenience prop: passing a solid color promotes the icon to 'fill' weight */
  fill?: string;
  /** Optional stroke weight hint (higher values promote to 'bold' weight) */
  strokeWidth?: number;
  duotoneOpacity?: number;
  className?: string;
  style?: React.CSSProperties;
  'aria-hidden'?: boolean | 'true' | 'false';
  'aria-label'?: string;
}

function createBoodfyIcon(
  PhosphorIcon: Icon,
  defaultWeight: IconWeight,
  defaultDuotoneOpacity = 0.22,
): React.FC<BoodfyIconProps> {
  const WrappedIcon = React.memo(function BoodfyIcon({
    size = 20,
    color = 'currentColor',
    weight,
    fill,
    strokeWidth,
    duotoneOpacity = defaultDuotoneOpacity,
    className,
    style,
    'aria-hidden': ariaHidden = true,
    'aria-label': ariaLabel,
  }: BoodfyIconProps) {
    const hasSolidFill =
      typeof fill === 'string' &&
      fill.length > 0 &&
      fill !== 'none' &&
      fill !== 'transparent';

    const resolvedWeight: IconWeight =
      weight ??
      (hasSolidFill
        ? 'fill'
        : strokeWidth && strokeWidth >= 2.3 && defaultWeight !== 'duotone'
          ? 'bold'
          : defaultWeight);

    const isDuotone = resolvedWeight === 'duotone';
    const mergedClassName = isDuotone
      ? `boodfy-icon boodfy-icon-duotone${className ? ` ${className}` : ''}`
      : `boodfy-icon${className ? ` ${className}` : ''}`;

    const mergedStyle: React.CSSProperties | undefined = isDuotone
      ? ({
          ...style,
          '--boodfy-duotone-opacity': duotoneOpacity,
        } as React.CSSProperties)
      : style;

    return (
      <PhosphorIcon
        size={size}
        color={color}
        weight={resolvedWeight}
        className={mergedClassName}
        style={mergedStyle}
        aria-hidden={ariaLabel ? undefined : ariaHidden}
        aria-label={ariaLabel}
      />
    );
  });
  return WrappedIcon;
}

// ── Editorial & Semantic Duotone Icons (signature Boodfy two-tone depth) ──
export const AlertCircle = createBoodfyIcon(WarningCircleIcon, 'duotone', 0.22);
export const Award = createBoodfyIcon(MedalIcon, 'duotone', 0.26);
export const Bookmark = createBoodfyIcon(BookmarkSimpleIcon, 'duotone', 0.22);
export const BookOpen = createBoodfyIcon(BookOpenTextIcon, 'duotone', 0.24);
export const Calendar = createBoodfyIcon(CalendarBlankIcon, 'duotone', 0.22);
export const CheckCircle2 = createBoodfyIcon(CheckCircleIcon, 'duotone', 0.26);
export const Clock = createBoodfyIcon(ClockIcon, 'duotone', 0.22);
export const Coffee = createBoodfyIcon(CoffeeIcon, 'duotone', 0.24);
export const Copy = createBoodfyIcon(CopySimpleIcon, 'duotone', 0.2);
export const Cpu = createBoodfyIcon(CpuIcon, 'duotone', 0.22);
export const Eraser = createBoodfyIcon(EraserIcon, 'duotone', 0.24);
export const Eye = createBoodfyIcon(EyeIcon, 'duotone', 0.2);
export const EyeOff = createBoodfyIcon(EyeSlashIcon, 'duotone', 0.2);
export const FileText = createBoodfyIcon(FileTextIcon, 'duotone', 0.22);
export const FileWarning = createBoodfyIcon(FileXIcon, 'duotone', 0.24);
export const Folder = createBoodfyIcon(FolderIcon, 'duotone', 0.22);
export const FolderOpen = createBoodfyIcon(FolderOpenIcon, 'duotone', 0.24);
export const Globe = createBoodfyIcon(GlobeIcon, 'duotone', 0.22);
export const GraduationCap = createBoodfyIcon(GraduationCapIcon, 'duotone', 0.26);
export const Grid3x3 = createBoodfyIcon(SquaresFourIcon, 'duotone', 0.22);
export const Hand = createBoodfyIcon(HandIcon, 'duotone', 0.24);
export const HardDrive = createBoodfyIcon(HardDriveIcon, 'duotone', 0.22);
export const Headphones = createBoodfyIcon(HeadphonesIcon, 'duotone', 0.26);
export const Highlighter = createBoodfyIcon(HighlighterIcon, 'duotone', 0.24);
export const History = createBoodfyIcon(ClockCounterClockwiseIcon, 'duotone', 0.22);
export const Info = createBoodfyIcon(InfoIcon, 'duotone', 0.22);
export const KeyRound = createBoodfyIcon(KeyIcon, 'duotone', 0.22);
export const List = createBoodfyIcon(ListBulletsIcon, 'duotone', 0.22);
export const ListOrdered = createBoodfyIcon(ListNumbersIcon, 'duotone', 0.22);
export const ListTree = createBoodfyIcon(TreeStructureIcon, 'duotone', 0.22);
export const MapPin = createBoodfyIcon(MapPinIcon, 'duotone', 0.24);
export const Monitor = createBoodfyIcon(MonitorIcon, 'duotone', 0.22);
export const MonitorUp = createBoodfyIcon(MonitorArrowUpIcon, 'duotone', 0.22);
export const Moon = createBoodfyIcon(MoonStarsIcon, 'duotone', 0.28);
export const NotebookPen = createBoodfyIcon(NotePencilIcon, 'duotone', 0.24);
export const Pencil = createBoodfyIcon(PencilSimpleIcon, 'duotone', 0.22);
export const PenTool = createBoodfyIcon(PenNibIcon, 'duotone', 0.26);
export const Search = createBoodfyIcon(MagnifyingGlassIcon, 'duotone', 0.2);
export const Settings = createBoodfyIcon(GearSixIcon, 'duotone', 0.24);
export const Settings2 = createBoodfyIcon(SlidersHorizontalIcon, 'duotone', 0.22);
export const ShieldCheck = createBoodfyIcon(ShieldCheckIcon, 'duotone', 0.26);
export const Sidebar = createBoodfyIcon(SidebarSimpleIcon, 'duotone', 0.22);
export const SlidersHorizontal = createBoodfyIcon(SlidersHorizontalIcon, 'duotone', 0.22);
export const Sparkles = createBoodfyIcon(SparkleIcon, 'duotone', 0.28);
export const Sun = createBoodfyIcon(SunIcon, 'duotone', 0.28);
export const Tag = createBoodfyIcon(TagIcon, 'duotone', 0.24);
export const Target = createBoodfyIcon(TargetIcon, 'duotone', 0.26);
export const Timer = createBoodfyIcon(TimerIcon, 'duotone', 0.24);
export const Trash2 = createBoodfyIcon(TrashIcon, 'duotone', 0.22);
export const Type = createBoodfyIcon(TextAaIcon, 'duotone', 0.2);
export const UploadCloud = createBoodfyIcon(CloudArrowUpIcon, 'duotone', 0.26);
export const WifiOff = createBoodfyIcon(WifiSlashIcon, 'duotone', 0.22);
export const XCircle = createBoodfyIcon(XCircleIcon, 'duotone', 0.26);
export const Zap = createBoodfyIcon(LightningIcon, 'duotone', 0.28);

// ── Crisp Structural Navigation & Controls (bold / fill precision weights) ──
export const AlignLeft = createBoodfyIcon(TextAlignLeftIcon, 'bold');
export const ArrowLeft = createBoodfyIcon(ArrowLeftIcon, 'bold');
export const ArrowRight = createBoodfyIcon(ArrowRightIcon, 'bold');
export const ArrowUpRight = createBoodfyIcon(ArrowUpRightIcon, 'bold');
export const Check = createBoodfyIcon(CheckIcon, 'bold');
export const ChevronDown = createBoodfyIcon(CaretDownIcon, 'bold');
export const ChevronLeft = createBoodfyIcon(CaretLeftIcon, 'bold');
export const ChevronRight = createBoodfyIcon(CaretRightIcon, 'bold');
export const ChevronUp = createBoodfyIcon(CaretUpIcon, 'bold');
export const ChevronsDownUp = createBoodfyIcon(ArrowsInLineVerticalIcon, 'bold');
export const ChevronsUpDown = createBoodfyIcon(ArrowsOutLineVerticalIcon, 'bold');
export const CornerDownRight = createBoodfyIcon(ArrowElbowDownRightIcon, 'bold');
export const ExternalLink = createBoodfyIcon(ArrowSquareOutIcon, 'bold');
export const Loader2 = createBoodfyIcon(CircleNotchIcon, 'bold');
export const Maximize = createBoodfyIcon(ArrowsOutSimpleIcon, 'bold');
export const Minimize = createBoodfyIcon(ArrowsInSimpleIcon, 'bold');
export const Minus = createBoodfyIcon(MinusIcon, 'bold');
export const MoreVertical = createBoodfyIcon(DotsThreeVerticalIcon, 'bold');
export const Pause = createBoodfyIcon(PauseIcon, 'fill');
export const Play = createBoodfyIcon(PlayIcon, 'fill');
export const Plus = createBoodfyIcon(PlusIcon, 'bold');
export const Redo2 = createBoodfyIcon(ArrowUUpRightIcon, 'bold');
export const RefreshCw = createBoodfyIcon(ArrowsClockwiseIcon, 'bold');
export const RotateCcw = createBoodfyIcon(ArrowCounterClockwiseIcon, 'bold');
export const RotateCw = createBoodfyIcon(ArrowClockwiseIcon, 'bold');
export const SkipBack = createBoodfyIcon(SkipBackIcon, 'fill');
export const SkipForward = createBoodfyIcon(SkipForwardIcon, 'fill');
export const Undo2 = createBoodfyIcon(ArrowUUpLeftIcon, 'bold');
export const X = createBoodfyIcon(XIcon, 'bold');
export const ZoomIn = createBoodfyIcon(MagnifyingGlassPlusIcon, 'bold');
export const ZoomOut = createBoodfyIcon(MagnifyingGlassMinusIcon, 'bold');

// ── GPU Animated Icons (only those actively used in the app) ──
export {
  AnimatedBookmarkIcon,
  AnimatedBrainIcon,
  AnimatedCloudDownloadIcon,
  AnimatedEqualizerBars,
  AnimatedFlameIcon,
  AnimatedHeadphonesIcon,
  AnimatedHighlighterIcon,
  AnimatedOutcomeIcon,
  AnimatedRefreshIcon,
  AnimatedTrophyIcon,
} from './AnimatedIcons';

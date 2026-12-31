import type { ComponentType } from "react";
import {
  Archive as PhArchive,
  ArrowBendDoubleUpLeft as PhArrowBendDoubleUpLeft,
  ArrowBendUpLeft as PhArrowBendUpLeft,
  ArrowCounterClockwise as PhArrowCounterClockwise,
  ArrowLeft as PhArrowLeft,
  ArrowSquareOut as PhArrowSquareOut,
  ArrowsClockwise as PhArrowsClockwise,
  ArrowsInSimple as PhArrowsInSimple,
  ArrowsOutSimple as PhArrowsOutSimple,
  Bell as PhBell,
  CalendarBlank as PhCalendarBlank,
  CaretDown as PhCaretDown,
  CaretLeft as PhCaretLeft,
  CaretRight as PhCaretRight,
  Check as PhCheck,
  CheckCircle as PhCheckCircle,
  CheckSquare as PhCheckSquare,
  Clock as PhClock,
  CloudArrowDown as PhCloudArrowDown,
  CloudArrowUp as PhCloudArrowUp,
  Columns as PhColumns,
  ColumnsPlusRight as PhColumnsPlusRight,
  Copy as PhCopy,
  DotsThree as PhDotsThree,
  DownloadSimple as PhDownloadSimple,
  EnvelopeSimple as PhEnvelopeSimple,
  EnvelopeSimpleOpen as PhEnvelopeSimpleOpen,
  Eraser as PhEraser,
  File as PhFile,
  FileCode as PhFileCode,
  FileImage as PhFileImage,
  FileLock as PhFileLock,
  FileText as PhFileText,
  FileXls as PhFileXls,
  FileZip as PhFileZip,
  Flag as PhFlag,
  FloppyDisk as PhFloppyDisk,
  FolderSimple as PhFolderSimple,
  FolderSimplePlus as PhFolderSimplePlus,
  Gear as PhGear,
  Globe as PhGlobe,
  HardDrive as PhHardDrive,
  Image as PhImage,
  Info as PhInfo,
  Key as PhKey,
  Keyboard as PhKeyboard,
  Link as PhLink,
  ListBullets as PhListBullets,
  ListChecks as PhListChecks,
  ListNumbers as PhListNumbers,
  LockSimple as PhLockSimple,
  MagnifyingGlass as PhMagnifyingGlass,
  Minus as PhMinus,
  NotePencil as PhNotePencil,
  PaperPlaneTilt as PhPaperPlaneTilt,
  Paperclip as PhPaperclip,
  PencilSimpleLine as PhPencilSimpleLine,
  PlugsConnected as PhPlugsConnected,
  Plus as PhPlus,
  Robot as PhRobot,
  ShareFat as PhShareFat,
  ShieldCheck as PhShieldCheck,
  ShieldWarning as PhShieldWarning,
  SidebarSimple as PhSidebarSimple,
  SlidersHorizontal as PhSlidersHorizontal,
  Sparkle as PhSparkle,
  Square as PhSquare,
  SquaresFour as PhSquaresFour,
  Stack as PhStack,
  Star as PhStar,
  TextAlignCenter as PhTextAlignCenter,
  TextAlignLeft as PhTextAlignLeft,
  TextAlignRight as PhTextAlignRight,
  TextB as PhTextB,
  TextItalic as PhTextItalic,
  TextT as PhTextT,
  TextUnderline as PhTextUnderline,
  Trash as PhTrash,
  Tray as PhTray,
  User as PhUser,
  Users as PhUsers,
  Warning as PhWarning,
  WarningCircle as PhWarningCircle,
  X as PhX,
  type IconProps as PhosphorIconProps,
  type IconWeight,
} from "@phosphor-icons/react";

/**
 * Smail 全站统一图标封装（#57 阶段二 — Phosphor Icons）：
 * - 默认 `regular` 线框，统一几何比例与光学视觉尺寸；
 * - 传入 `active` 或显式 `weight="duotone" | "fill"` 启用 Phosphor 双色/实心选中态；
 * - 兼容保留 `strokeWidth` / `fill` 过渡属性，避免旧调用点产生 DOM 告警。
 */
export interface AppIconProps
  extends Omit<PhosphorIconProps, "weight" | "fill"> {
  weight?: IconWeight;
  active?: boolean;
  activeWeight?: "duotone" | "fill";
  strokeWidth?: number;
  fill?: string;
}

export type AppIconComponent = ComponentType<AppIconProps>;

function wrap(
  PhosphorComp: ComponentType<PhosphorIconProps>,
  defaultWeight: IconWeight = "regular",
): AppIconComponent {
  return function SmailIcon({
    size = 16,
    weight,
    active = false,
    activeWeight = "duotone",
    strokeWidth: _ignoredStrokeWidth,
    fill,
    ...rest
  }: AppIconProps) {
    const resolvedWeight: IconWeight =
      weight ??
      (fill && fill !== "none"
        ? "fill"
        : active
          ? activeWeight
          : defaultWeight);
    return (
      <PhosphorComp
        size={size}
        weight={resolvedWeight}
        data-icon-weight={resolvedWeight}
        {...rest}
      />
    );
  };
}

export const AlertCircle = wrap(PhWarningCircle);
export const AlertTriangle = wrap(PhWarning);
export const AlignCenter = wrap(PhTextAlignCenter);
export const AlignLeft = wrap(PhTextAlignLeft);
export const AlignRight = wrap(PhTextAlignRight);
export const Archive = wrap(PhArchive);
export const ArrowLeft = wrap(PhArrowLeft);
export const Bell = wrap(PhBell);
export const Bold = wrap(PhTextB);
export const Calendar = wrap(PhCalendarBlank);
export const Check = wrap(PhCheck);
export const CheckCircle2 = wrap(PhCheckCircle);
export const CheckSquare = wrap(PhCheckSquare);
export const ChevronDown = wrap(PhCaretDown);
export const ChevronLeft = wrap(PhCaretLeft);
export const ChevronRight = wrap(PhCaretRight);
export const Clock = wrap(PhClock);
export const CloudDownload = wrap(PhCloudArrowDown);
export const CloudUpload = wrap(PhCloudArrowUp);
export const Columns2 = wrap(PhColumns);
export const Columns3 = wrap(PhColumnsPlusRight);
export const Copy = wrap(PhCopy);
export const Download = wrap(PhDownloadSimple);
export const ExternalLink = wrap(PhArrowSquareOut);
export const File = wrap(PhFile);
export const FileArchive = wrap(PhFileZip);
export const FileCode = wrap(PhFileCode);
export const FileImage = wrap(PhFileImage);
export const FileKey2 = wrap(PhFileLock);
export const FileSpreadsheet = wrap(PhFileXls);
export const FileText = wrap(PhFileText);
export const Flag = wrap(PhFlag);
export const Folder = wrap(PhFolderSimple);
export const FolderInput = wrap(PhFolderSimplePlus);
export const Forward = wrap(PhShareFat);
export const Globe = wrap(PhGlobe);
export const HardDrive = wrap(PhHardDrive);
export const Image = wrap(PhImage);
export const Inbox = wrap(PhTray);
export const Info = wrap(PhInfo);
export const Italic = wrap(PhTextItalic);
export const KeyRound = wrap(PhKey);
export const Keyboard = wrap(PhKeyboard);
export const Layers = wrap(PhStack);
export const LayoutGrid = wrap(PhSquaresFour);
export const Link2 = wrap(PhLink);
export const List = wrap(PhListBullets);
export const ListOrdered = wrap(PhListNumbers);
export const ListTodo = wrap(PhListChecks);
export const Lock = wrap(PhLockSimple);
export const Mail = wrap(PhEnvelopeSimple);
export const MailOpen = wrap(PhEnvelopeSimpleOpen);
export const MailPlus = wrap(PhNotePencil);
export const Maximize2 = wrap(PhArrowsOutSimple);
export const Minimize2 = wrap(PhArrowsInSimple);
export const Minus = wrap(PhMinus);
export const MoreHorizontal = wrap(PhDotsThree);
export const PanelLeftClose = wrap(PhSidebarSimple, "duotone");
export const PanelLeftOpen = wrap(PhSidebarSimple, "regular");
export const Paperclip = wrap(PhPaperclip);
export const PenLine = wrap(PhPencilSimpleLine);
export const PlugZap = wrap(PhPlugsConnected);
export const Plus = wrap(PhPlus);
export const RefreshCw = wrap(PhArrowsClockwise);
export const RemoveFormatting = wrap(PhEraser);
export const Reply = wrap(PhArrowBendUpLeft);
export const ReplyAll = wrap(PhArrowBendDoubleUpLeft);
export const Robot = wrap(PhRobot);
export const RotateCcw = wrap(PhArrowCounterClockwise);
export const Save = wrap(PhFloppyDisk);
export const Search = wrap(PhMagnifyingGlass);
export const Send = wrap(PhPaperPlaneTilt);
export const Settings = wrap(PhGear);
export const ShieldAlert = wrap(PhShieldWarning);
export const ShieldCheck = wrap(PhShieldCheck);
export const SlidersHorizontal = wrap(PhSlidersHorizontal);
export const Sparkle = wrap(PhSparkle);
export const Square = wrap(PhSquare);
export const SquarePen = wrap(PhNotePencil);
export const Star = wrap(PhStar);
export const Trash2 = wrap(PhTrash);
export const Type = wrap(PhTextT);
export const Underline = wrap(PhTextUnderline);
export const UserRound = wrap(PhUser);
export const Users = wrap(PhUsers);
export const X = wrap(PhX);

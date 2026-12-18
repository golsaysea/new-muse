import type { Author, Release } from "./types";

/**
 * Canonical public URL of New-muse's GitHub Pages website (zero third-party tracking).
 */
export const SITE_URL = "https://golsaysea.github.io/new-muse";

/** How the website and this guide link to the New-muse GitHub repository. */
export const REPO = {
  owner: "new-muse",
  name: "new-muse",
  url: "https://github.com/golsaysea/new-muse",
  cloneUrl: "https://github.com/golsaysea/new-muse.git",
  issuesUrl: "https://github.com/golsaysea/new-muse/issues",
  license: "MIT",
  language: "TypeScript",
  /** Top-level folders a reader can open straight away. */
  folders: ["desktop", "content", "agent-kit", "website", "docs"],
} as const;

export const AUTHOR: Author = {
  name: "New-muse Contributors",
  bio: null,
  sameAs: [],
};

/** Newest first. `url = null` indicates source build / local distribution until release binaries are attached. */
export const RELEASES: Release[] = [
  {
    version: "1.0.0",
    date: "2026-12-18",
    bytes: null,
    sha256: null,
    url: null,
    notes: [
      {
        en: "New-muse Holiday Edition: standalone MIT-licensed derivative rebranded with a Christmas winter theme, zero telemetry, default-off update checks, and local security hardening.",
        vi: "New-muse Phiên bản Giáng Sinh: bản phát triển độc lập theo giấy phép MIT với giao diện Giáng Sinh, tắt kiểm tra cập nhật mặc định và tăng cường bảo mật.",
        zh: "New-muse 圣诞版：基于 MIT 协议独立构建并换装冬日圣诞主题，默认关闭自动更新检查与遥测，强化本地安全与隐私隔离。",
        ja: "New-muse ホリデーエディション：MITライセンスの独立派生版としてクリスマス仕様へ刷新し、自動更新確認を初期状態でオフにするなどセキュリティを強化しました。",
      },
    ],
  },
];

export const LATEST_RELEASE: Release = RELEASES[0] as Release;

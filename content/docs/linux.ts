import type { DocArticle } from "../types";
import { FACTS } from "../facts";
import { REPO } from "../site";

// Build 4.0 (AC-LNX-03) — the experimental Linux build. Source of truth: desktop/linux/README.txt, which ships in the
// archive. Stated plainly: experimental, what was and was not tested, a screen is needed to sign in to Muse, and
// secrets are only encrypted when the desktop has a key store.

const LX = FACTS.linux;

export const DOCS_LINUX: DocArticle[] = [
  {
    slug: "install-linux",
    chapter: "start",
    order: 4,
    advanced: true,
    title: { en: `Run ${FACTS.productName} on Linux (experimental)`, vi: `Chạy ${FACTS.productName} trên Linux (thử nghiệm)`, zh: `在 Linux 上运行 ${FACTS.productName}（实验版）` },
    summary: {
      en: "Start the experimental Linux build, fix the sandbox notice, sign in to Muse with a screen and know how secrets are stored.",
      vi: "Chạy bản Linux thử nghiệm, xử lý thông báo về sandbox, đăng nhập Muse bằng một màn hình và biết bí mật được lưu thế nào.",
      zh: "启动实验版 Linux 构建，处理沙盒提示，用一块屏幕登录 Muse，并了解密钥如何存储。",
    },
    before: [
      {
        en: `The Linux build is experimental. It runs the same app as Windows and was tested on Ubuntu 24.04 with a stand-in for Muse: starting on a virtual screen, the agent API, the \`new-muse\` command line and Muse employees. Signing in to the real Muse on Linux has not been tested by us yet.`,
        vi: `Bản Linux là bản thử nghiệm. Nó chạy đúng app như trên Windows và đã được thử trên Ubuntu 24.04 với một bản giả lập Muse: khởi động trên màn hình ảo, API cho agent, dòng lệnh \`new-muse\` và nhân viên Muse. Việc đăng nhập Muse thật trên Linux thì chúng tôi chưa thử.`,
        zh: "Linux 版是实验版。它运行与 Windows 相同的应用，已在 Ubuntu 24.04 上用 Muse 的替身测试过：在虚拟屏幕上启动、智能体 API、`new-muse` 命令行和 Muse 员工。我们尚未测试在 Linux 上登录真正的 Muse。",
      },
      {
        en: `You need ${LX.requires.en}, plus the libraries any Chromium app needs: GTK 3, NSS, ALSA, libgbm and libxss.`,
        vi: `Bạn cần ${LX.requires.vi}, cùng các thư viện mà mọi app Chromium đều cần: GTK 3, NSS, ALSA, libgbm và libxss.`,
        zh: `你需要 ${LX.requires.en}，以及任何 Chromium 应用所需的库：GTK 3、NSS、ALSA、libgbm 和 libxss。`,
      },
      {
        en: `${FACTS.productName} is a non-commercial, open-source research project and is not affiliated with Meta. Get the archive from the [download page](/download) when one is listed there, or build it from the [source code](${REPO.url}) in the \`desktop\` folder.`,
        vi: `${FACTS.productName} là dự án nghiên cứu phi thương mại, mã nguồn mở và không liên kết với Meta. Lấy gói ở [trang tải về](/download) khi trang đó có gói Linux, hoặc tự dựng từ [mã nguồn](${REPO.url}) trong thư mục \`desktop\`.`,
        zh: `${FACTS.productName} 是一个非商业、开源的研究项目，与 Meta 无关联。当 [下载页面](/download) 列出压缩包时，从那里获取；或在 \`desktop\` 文件夹中从 [源代码](${REPO.url}) 构建。`,
      },
    ],
    steps: [
      {
        title: { en: "Extract and check the archive", vi: "Giải nén và kiểm gói", zh: "解压并检查压缩包" },
        body: {
          en: `The archive is named \`${LX.archive}\` and comes with a \`.sha256\` file. Check it, then extract it into a folder **whose path has no space in it**, such as \`~/New-muse\`: the sandbox helper refuses to start from a path with a space.`,
          vi: `Gói có tên \`${LX.archive}\` và đi kèm một tệp \`.sha256\`. Kiểm gói rồi giải nén vào một thư mục **có đường dẫn không chứa dấu cách**, ví dụ \`~/New-muse\`: bộ trợ giúp sandbox từ chối chạy từ đường dẫn có dấu cách.`,
          zh: `压缩包名为 \`${LX.archive}\`，并附带一个 \`.sha256\` 文件。检查它，然后把它解压到一个**路径中不含空格**的文件夹，例如 \`~/New-muse\`：沙盒助手拒绝从含空格的路径启动。`,
        },
        code: { lang: "bash", text: `sha256sum -c ${LX.archive}.sha256\nmkdir -p ~/New-muse && tar -xzf ${LX.archive} -C ~/New-muse --strip-components=1` },
      },
      {
        title: { en: "Start the app", vi: "Mở app", zh: "启动应用" },
        body: {
          en: `Run \`./new-muse\` in that folder as a normal user; running as root is refused. \`./install.sh\` adds ${FACTS.productName} to the application menu and puts the \`new-muse\` command line in \`${LX.cliDir}\`. If a library is missing, the terminal names it.`,
          vi: `Chạy \`./new-muse\` trong thư mục đó bằng người dùng thường; chạy bằng root sẽ bị từ chối. \`./install.sh\` thêm ${FACTS.productName} vào trình đơn ứng dụng và đặt dòng lệnh \`new-muse\` vào \`${LX.cliDir}\`. Thiếu thư viện nào thì cửa sổ dòng lệnh nêu tên thư viện đó.`,
          zh: `在该文件夹中以普通用户运行 \`./new-muse\`；以 root 运行会被拒绝。\`./install.sh\` 会把 ${FACTS.productName} 添加到应用程序菜单，并把 \`new-muse\` 命令行放入 \`${LX.cliDir}\`。如果缺少某个库，终端会指出它的名字。`,
        },
        code: { lang: "bash", text: "cd ~/New-muse\n./new-muse\n./install.sh" },
      },
      {
        title: { en: "If it mentions the sandbox", vi: "Nếu app nhắc tới sandbox", zh: "如果它提到沙盒" },
        body: {
          en: "Chromium’s sandbox needs either user namespaces for ordinary programs or its own helper. Ubuntu 24.04 and later, and most containers, restrict the first. When `./new-muse` says so, run `./install.sh --sandbox` once; it asks for your password to set up the helper.\n\n`--no-sandbox` also starts the app, but web pages then run unconfined. Use it only on a machine you fully control.",
          vi: "Sandbox của Chromium cần user namespace cho chương trình thường hoặc bộ trợ giúp riêng của nó. Ubuntu 24.04 trở lên và phần lớn container hạn chế cách thứ nhất. Khi `./new-muse` báo như vậy, chạy `./install.sh --sandbox` một lần; lệnh sẽ hỏi mật khẩu của bạn để thiết lập bộ trợ giúp.\n\n`--no-sandbox` cũng mở được app, nhưng khi đó trang web chạy không bị giới hạn. Chỉ dùng trên máy bạn kiểm soát hoàn toàn.",
          zh: "Chromium 的沙盒需要普通程序可用的用户命名空间，或它自己的助手。Ubuntu 24.04 及更高版本以及大多数容器都限制前者。当 `./new-muse` 这样提示时，运行一次 `./install.sh --sandbox`；它会要求你输入密码来设置助手。\n\n`--no-sandbox` 也能启动应用，但那样网页会在不受限制的情况下运行。只在你完全控制的电脑上使用它。",
        },
        code: { lang: "bash", text: "./install.sh --sandbox" },
      },
      {
        title: { en: "Sign in to Muse with a screen", vi: "Đăng nhập Muse bằng một màn hình", zh: "用一块屏幕登录 Muse" },
        body: {
          en: "Signing in to Muse opens a browser window, so it needs a screen you can see: a desktop session, or VNC to a virtual screen (for example `x11vnc`). After signing in, the app can keep running on a server with no one watching.\n\nOn a server with no screen, start the app on a virtual one with `xvfb-run -a ./new-muse` (package `xvfb`). Stop it with `./new-muse --quit` from a terminal on the same screen, or `kill <pid>`; it closes its data store first.",
          vi: "Đăng nhập Muse mở một cửa sổ trình duyệt, nên cần một màn hình bạn nhìn thấy được: phiên desktop, hoặc VNC vào màn hình ảo (ví dụ `x11vnc`). Đăng nhập xong, app có thể chạy tiếp trên máy chủ mà không cần ai ngồi trước.\n\nTrên máy chủ không có màn hình, mở app trên màn hình ảo bằng `xvfb-run -a ./new-muse` (gói `xvfb`). Dừng app bằng `./new-muse --quit` từ một cửa sổ dòng lệnh trên cùng màn hình đó, hoặc `kill <pid>`; app đóng kho dữ liệu trước khi thoát.",
          zh: "登录 Muse 会打开一个浏览器窗口，因此需要一块你能看见的屏幕：桌面会话，或通过 VNC 连接到虚拟屏幕（例如 `x11vnc`）。登录后，应用可以在无人值守的服务器上继续运行。\n\n在没有屏幕的服务器上，用 `xvfb-run -a ./new-muse`（`xvfb` 软件包）在虚拟屏幕上启动应用。用同一屏幕的终端中的 `./new-muse --quit` 或 `kill <pid>` 停止它；它会先关闭其数据存储。",
        },
        code: { lang: "bash", text: "xvfb-run -a ./new-muse" },
      },
      {
        title: { en: "Check how secrets are stored", vi: "Kiểm cách lưu bí mật", zh: "检查密钥如何存储" },
        body: {
          en: `Open **Settings › Security**. Proxy passwords, the tunnel token and signing keys are stored in one of two ways, and the screen says which:\n- **With a desktop key store** (GNOME Keyring, KWallet) — encrypted for your account.\n- **Without one** — a bare server or a virtual screen — stored **not encrypted** in \`${LX.dataDir}/vault.json\`, readable only by your Linux account.\n\nSecrets saved with a key store cannot be opened in a session without it. If you run the same data both ways, start the app with \`--password-store=basic\` every time so nothing depends on the key store.`,
          vi: `Mở **Cài đặt › Bảo mật**. Mật khẩu proxy, token đường hầm và khoá ký được lưu theo một trong hai cách, và màn hình ghi rõ đang là cách nào:\n- **Có kho khoá của desktop** (GNOME Keyring, KWallet) — được mã hoá cho tài khoản của bạn.\n- **Không có** — máy chủ trần hoặc màn hình ảo — lưu **không mã hoá** trong \`${LX.dataDir}/vault.json\`, chỉ tài khoản Linux của bạn đọc được.\n\nBí mật đã lưu bằng kho khoá thì không mở được trong phiên không có kho khoá. Nếu bạn chạy cùng một dữ liệu theo cả hai cách, hãy luôn mở app với \`--password-store=basic\` để không gì phụ thuộc vào kho khoá.`,
          zh: `打开 **设置 › 安全**。代理密码、隧道令牌和签名密钥以两种方式之一存储，屏幕上会说明是哪一种：\n- **有桌面密钥存储**（GNOME Keyring、KWallet）——为你的账号加密。\n- **没有**——裸服务器或虚拟屏幕——以**未加密**方式存储在 \`${LX.dataDir}/vault.json\` 中，只有你的 Linux 账号可读。\n\n用密钥存储保存的密钥无法在没有它的会话中打开。如果你以两种方式运行同一份数据，请每次都用 \`--password-store=basic\` 启动应用，这样什么都不依赖密钥存储。`,
        },
        shot: "linux-security",
      },
      {
        title: { en: "Update, remove and find your data", vi: "Cập nhật, gỡ và tìm dữ liệu", zh: "更新、卸载并找到你的数据" },
        body: {
          en: `**Settings › About** shows “experimental Linux build” and tells you when a newer version is out; on Linux the app does not install it by itself. To update, extract the new archive next to the old one, run its \`./install.sh\`, then delete the old folder.\n\n\`./uninstall.sh\` removes the menu entry, the command and the autostart entry of that copy. Your data is outside the folder and stays: \`${LX.dataDir}\` holds the store, logs, employees and the browser profiles of your Muse accounts; \`~/Pictures/New-muse\` holds the media library.\n\nClosing the window keeps the app running in the tray. On a desktop without a tray, such as plain GNOME, run \`./new-muse\` again to bring the window back.`,
          vi: `**Cài đặt › Giới thiệu** ghi “bản Linux thử nghiệm” và báo khi có phiên bản mới; trên Linux app không tự cài bản mới. Muốn cập nhật, giải nén gói mới bên cạnh thư mục cũ, chạy \`./install.sh\` của gói mới rồi xoá thư mục cũ.\n\n\`./uninstall.sh\` gỡ mục trong trình đơn, lệnh và mục tự khởi động của bản đó. Dữ liệu nằm ngoài thư mục nên vẫn còn: \`${LX.dataDir}\` chứa kho dữ liệu, nhật ký, nhân viên và hồ sơ trình duyệt của các tài khoản Muse; \`~/Pictures/New-muse\` chứa thư viện media.\n\nĐóng cửa sổ thì app vẫn chạy ở khay hệ thống. Trên desktop không có khay, như GNOME gốc, chạy lại \`./new-muse\` để hiện cửa sổ.`,
          zh: `**设置 › 关于** 会显示“实验版 Linux 构建”，并在有新版本时告诉你；在 Linux 上应用不会自行安装它。要更新，请把新压缩包解压到旧的旁边，运行它的 \`./install.sh\`，然后删除旧文件夹。\n\n\`./uninstall.sh\` 会移除该副本的菜单项、命令和自启动项。你的数据在文件夹之外，会保留下来：\`${LX.dataDir}\` 存放存储、日志、员工和你的 Muse 账号的浏览器配置文件；\`~/Pictures/New-muse\` 存放媒体素材库。\n\n关闭窗口后应用仍在托盘中运行。在没有托盘的桌面上，例如原版 GNOME，再次运行 \`./new-muse\` 即可把窗口带回来。`,
        },
        shot: "linux-about",
      },
    ],
    success: {
      en: "The New-muse window opens, Settings › About shows the experimental Linux build label, and new-muse status answers in a terminal.",
      vi: "Cửa sổ New-muse mở ra, Cài đặt › Giới thiệu ghi nhãn bản Linux thử nghiệm, và new-muse status trả lời trong cửa sổ dòng lệnh.",
      zh: "New-muse 窗口已打开，“设置 › 关于”显示实验版 Linux 构建标签，并且 new-muse status 能在终端中响应。",
    },
    troubleshoot: [
      {
        q: { en: "The app exits at once with a message about the sandbox.", vi: "App thoát ngay kèm thông báo về sandbox.", zh: "应用立即退出，并显示一条关于沙盒的消息。" },
        a: {
          en: "Run ./install.sh --sandbox once, and make sure the folder path has no space. Do not run the app as root; Chromium refuses it.",
          vi: "Chạy ./install.sh --sandbox một lần, và kiểm đường dẫn thư mục không có dấu cách. Đừng chạy app bằng root; Chromium từ chối việc đó.",
          zh: "运行一次 ./install.sh --sandbox，并确保文件夹路径不含空格。不要以 root 运行应用；Chromium 会拒绝。",
        },
      },
      {
        q: { en: "It says a library is missing.", vi: "App báo thiếu thư viện.", zh: "它说缺少一个库。" },
        a: {
          en: "Install the package that provides the named library with your distribution’s package manager. The usual ones are GTK 3, NSS, ALSA, libgbm and libxss.",
          vi: "Cài gói chứa thư viện được nêu tên bằng trình quản lý gói của bản Linux bạn dùng. Thường gặp là GTK 3, NSS, ALSA, libgbm và libxss.",
          zh: "用你的发行版的包管理器安装提供所指库的软件包。常见的有 GTK 3、NSS、ALSA、libgbm 和 libxss。",
        },
      },
      {
        q: { en: "Saved secrets cannot be opened after I moved to a server.", vi: "Chuyển sang máy chủ thì không mở được bí mật đã lưu.", zh: "我移到服务器后，保存的密钥打不开了。" },
        a: {
          en: "They were encrypted with a desktop key store that the server session does not have. The app keeps them and does not overwrite them. Open the app again in a session with that key store, or enter the secrets again.",
          vi: "Chúng đã được mã hoá bằng kho khoá của desktop mà phiên trên máy chủ không có. App giữ nguyên, không ghi đè. Mở lại app trong phiên có kho khoá đó, hoặc nhập lại các bí mật.",
          zh: "它们是用桌面密钥存储加密的，而服务器会话没有它。应用会保留它们，不会覆盖。在有该密钥存储的会话中再次打开应用，或重新输入密钥。",
        },
      },
      {
        q: { en: "I cannot sign in to Muse on a server.", vi: "Tôi không đăng nhập Muse được trên máy chủ.", zh: "我无法在服务器上登录 Muse。" },
        a: {
          en: "Sign-in needs a visible screen. Connect with VNC to the virtual screen the app runs on, sign in there, then disconnect. We have not tested sign-in to the real Muse on Linux, so please report what you see.",
          vi: "Đăng nhập cần một màn hình nhìn thấy được. Nối VNC vào màn hình ảo app đang chạy, đăng nhập ở đó rồi ngắt. Chúng tôi chưa thử đăng nhập Muse thật trên Linux, nên rất mong bạn báo lại điều bạn gặp.",
          zh: "登录需要一块可见的屏幕。用 VNC 连接到应用运行的虚拟屏幕，在那里登录，然后断开。我们尚未测试在 Linux 上登录真正的 Muse，所以请报告你看到的情况。",
        },
      },
    ],
    related: ["install", "first-open", "cli", "privacy-and-data"],
    appRoute: "/settings/about",
    updated: "2026-12-05",
  },
];

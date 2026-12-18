import type { DocArticle } from "../types";
import { FACTS } from "../facts";

export const DOCS_LIBRARY: DocArticle[] = [
  {
    slug: "library",
    chapter: "library",
    order: 1,
    title: { en: "Find and reuse results", vi: "Tìm và dùng lại kết quả", zh: "查找并重复使用结果" },
    summary: {
      en: "Find finished results in Library, filter by prompt or batch, open local files, and reuse an image as a Studio reference.",
      vi: "Tìm kết quả trong Thư viện, lọc theo prompt hoặc lô, mở tệp trên máy và dùng lại ảnh làm tham chiếu trong Studio.",
      zh: "在素材库中找到已完成的结果，按提示词或批次筛选，打开本地文件，并将图片作为工作室参考重复使用。",
    },
    before: [
      {
        en: "Finish a job and allow its result to download.",
        vi: "Hoàn tất một lượt và chờ tải kết quả về máy.",
        zh: "完成一个任务，并让其结果下载完成。",
      },
      {
        en: "Keep the downloaded files available in their saved locations.",
        vi: "Giữ các tệp đã tải tại vị trí lưu để app mở được.",
        zh: "让下载的文件保留在保存位置可用。",
      },
    ],
    steps: [
      {
        title: { en: "1. Open Library", vi: "1. Mở Thư viện", zh: "1. 打开素材库" },
        body: {
          en: `Open Library in ${FACTS.productName}. Browse the finished results, or narrow the view by type, batch, account, or favorites.`,
          vi: `Mở Thư viện trong ${FACTS.productName}. Duyệt kết quả hoàn chỉnh hoặc lọc theo loại, lô, tài khoản hay Yêu thích.`,
          zh: `在 ${FACTS.productName} 中打开素材库。浏览已完成的结果，或按类型、批次、账号或收藏缩小视图范围。`,
        },
        shot: "library-grid",
      },
      {
        title: { en: "2. Search by prompt", vi: "2. Tìm theo prompt", zh: "2. 按提示词搜索" },
        body: {
          en: "Use the prompt search to find words from the original request. If nothing appears, clear other filters and try a shorter phrase.",
          vi: "Dùng Tìm theo prompt để tìm từ có trong yêu cầu gốc. Nếu không thấy kết quả, bỏ các bộ lọc khác và thử cụm từ ngắn hơn.",
          zh: "使用提示词搜索查找原始请求中的词语。如果没有出现任何内容，清除其他筛选条件并尝试更短的短语。",
        },
      },
      {
        title: { en: "3. Preview and open the file", vi: "3. Xem và mở tệp", zh: "3. 预览并打开文件" },
        body: {
          en: "Open an item to inspect it and its details. Use Open file to launch the saved file or the folder action to locate it on your PC.",
          vi: "Mở tác phẩm để xem kết quả và thông tin chi tiết. Chọn Mở file để mở tệp đã lưu hoặc Hiện trong thư mục để tìm vị trí trên máy.",
          zh: "打开一个项目以查看它及其详细信息。使用打开文件启动已保存的文件，或使用文件夹操作在你的电脑上定位它。",
        },
        shot: "library-detail",
      },
      {
        title: { en: "4. Reuse an image in Studio", vi: "4. Dùng lại ảnh trong Studio", zh: "4. 在工作室中重复使用图片" },
        body: {
          en: "For an image, choose Use as reference image. Check the attachment in Studio, describe the changes you want, and send only when ready. Reuse creates a new request; it does not change the original file.",
          vi: "Với ảnh, chọn Dùng làm ảnh tham chiếu. Kiểm tra ảnh đính kèm trong Studio, mô tả phần muốn đổi rồi mới gửi. Dùng lại sẽ tạo yêu cầu mới, không sửa tệp gốc.",
          zh: "对于图片，选择用作参考图片。检查工作室中的附件，描述你想要的更改，并只在准备好时发送。重复使用会创建一个新请求；它不会更改原始文件。",
        },
      },
    ],
    success: {
      en: "You can find a finished result, open its local file, and bring a saved image into Studio as a reference.",
      vi: "Bạn tìm được kết quả hoàn chỉnh, mở được tệp trên máy và đưa ảnh đã lưu vào Studio làm tham chiếu.",
      zh: "你可以找到已完成的结果，打开其本地文件，并将已保存的图片带入工作室作为参考。",
    },
    troubleshoot: [
      {
        q: {
          en: "Why is Library empty?",
          vi: "Vì sao Thư viện trống?",
          zh: "为什么素材库是空的？",
        },
        a: {
          en: "Check that a job finished and its result downloaded. Clear search and filters, then inspect the job in Queue if the file is still missing.",
          vi: "Kiểm tra lượt đã xong và kết quả đã tải về chưa. Xoá tìm kiếm cùng bộ lọc, rồi mở lượt trong Hàng chờ nếu vẫn thiếu tệp.",
          zh: "检查任务是否已完成且结果已下载。清除搜索和筛选条件，然后如果文件仍然缺失，在队列中查看该任务。",
        },
      },
      {
        q: {
          en: "The app says the file is missing. What should I check?",
          vi: "App báo không tìm thấy tệp thì kiểm tra gì?",
          zh: "应用说文件缺失。我应该检查什么？",
        },
        a: {
          en: "The file may have been moved or deleted. Restore it to its saved location if possible, then use Rescan to refresh the library's file status.",
          vi: "Tệp có thể đã bị chuyển hoặc xoá. Nếu được, đưa tệp về vị trí đã lưu rồi chọn Quét lại để cập nhật tình trạng tệp trong thư viện.",
          zh: "文件可能已被移动或删除。如果可能，将其恢复到保存位置，然后使用重新扫描刷新素材库的文件状态。",
        },
      },
      {
        q: {
          en: "Will changing the library folder move existing results?",
          vi: "Đổi thư mục thư viện có chuyển kết quả cũ không?",
          zh: "更改素材库文件夹会移动已有结果吗？",
        },
        a: {
          en: "No. General settings changes the destination for new files only. Existing files remain in their original locations.",
          vi: "Không. Thay đổi trong Cài đặt › Chung chỉ áp dụng cho tệp mới. Tệp đang có vẫn nằm ở vị trí cũ.",
          zh: "不会。通用设置只更改新文件的目标位置。已有文件仍保留在其原始位置。",
        },
      },
    ],
    related: ["extend-video", "reference-files", "queue", "batches", "settings-overview"],
    appRoute: "/library",
    updated: "2026-11-03",
  },
  {
    slug: "extend-video",
    chapter: "library",
    order: 2,
    title: { en: "Extend a video", vi: "Kéo dài video", zh: "延长视频" },
    summary: {
      en: `Continue a Muse video from Library about ${FACTS.extend.stepSeconds} seconds per step, up to ${FACTS.extend.maxSteps} steps (about ${FACTS.extend.maxSeconds} seconds), and get one longer video each time.`,
      vi: `Nối tiếp một video Muse trong Thư viện, mỗi lần khoảng ${FACTS.extend.stepSeconds} giây, tối đa ${FACTS.extend.maxSteps} lần (khoảng ${FACTS.extend.maxSeconds} giây), mỗi lần ra một video dài hơn.`,
      zh: `继续素材库中的一个 Muse 视频，每步约 ${FACTS.extend.stepSeconds} 秒，最多 ${FACTS.extend.maxSteps} 步（约 ${FACTS.extend.maxSeconds} 秒），每次得到一个更长的视频。`,
    },
    before: [
      {
        en: "Pick a video Muse made through New-muse: from Studio, a batch or an AI agent.",
        vi: "Chọn video do Muse tạo qua New-muse: từ Studio, Hàng loạt hay AI agent.",
        zh: "选择一个 Muse 通过 New-muse 制作的视频：来自工作室、批次或 AI 智能体。",
      },
      {
        en: "The Muse account that made the video must still be in Accounts, ready, with usage limit remaining.",
        vi: "Tài khoản Muse đã tạo video vẫn phải còn trong Tài khoản, đang sẵn sàng và còn hạn mức.",
        zh: "制作该视频的 Muse 账号必须仍在账号页面中、处于就绪状态，并有剩余可用额度。",
      },
    ],
    steps: [
      {
        title: { en: "1. Open the video and choose Extend video", vi: "1. Mở video và chọn Kéo dài video", zh: "1. 打开视频并选择延长视频" },
        body: {
          en: "Open Library, click the video, and choose Extend video. If the button is grey, the line under it says why, for example that the account is missing or the video has no Muse conversation.",
          vi: "Mở Thư viện, bấm vào video rồi chọn Kéo dài video. Nếu nút bị mờ, dòng chữ bên dưới cho biết lý do, ví dụ thiếu tài khoản hoặc video chưa có hội thoại Muse.",
          zh: "打开素材库，点击视频，然后选择延长视频。如果按钮呈灰色，其下方的文字会说明原因，例如账号缺失或视频没有 Muse 对话。",
        },
        shot: "library-extend",
      },
      {
        title: { en: "2. Choose how to continue", vi: "2. Chọn cách nối tiếp", zh: "2. 选择如何继续" },
        body: {
          en: "Auto lets Muse continue the same scene. Based on description lets you write what should happen next, for example “the boat drifts under a small wooden bridge”.",
          vi: "Tự động để Muse nối tiếp đúng cảnh đang có. Theo mô tả cho bạn viết cảnh tiếp theo, ví dụ “chiếc thuyền trôi qua dưới một cây cầu gỗ nhỏ”.",
          zh: "自动让 Muse 继续同一场景。基于描述让你写下接下来应该发生什么，例如“小船漂到一座小木桥下”。",
        },
        shot: "extend-sheet",
      },
      {
        title: { en: "3. Set how long", vi: "3. Chọn dài bao nhiêu", zh: "3. 设置延长多长" },
        body: {
          en: `Steps sets how many times to extend (1–${FACTS.extend.maxSteps}); Target length stops near the length you pick (up to ${FACTS.extend.maxSeconds} seconds). Each step is one Muse request and may use usage limit.`,
          vi: `Số lần là số lần kéo dài (1–${FACTS.extend.maxSteps}); Đến khoảng dừng khi gần tới độ dài bạn chọn (tối đa ${FACTS.extend.maxSeconds} giây). Mỗi lần là một yêu cầu Muse và có thể dùng hạn mức.`,
          zh: `步数设置延长次数（1–${FACTS.extend.maxSteps}）；目标时长会在接近你选择的长度时停止（最多 ${FACTS.extend.maxSeconds} 秒）。每一步都是一个 Muse 请求，可能会消耗可用额度。`,
        },
      },
      {
        title: { en: "4. Start and follow the chain", vi: "4. Bắt đầu và theo dõi chuỗi", zh: "4. 开始并跟进链条" },
        body: {
          en: "Choose Start extending. Each finished step adds one new, longer video to Library; the original stays as it was. Use View chain to see every step or to stop the chain.",
          vi: "Bấm Bắt đầu kéo dài. Mỗi lần xong sẽ thêm một video mới, dài hơn vào Thư viện; video gốc vẫn giữ nguyên. Chọn Xem chuỗi để xem từng lần hoặc dừng chuỗi.",
          zh: "选择开始延长。每完成一步，素材库中就会新增一个更长的新视频；原视频保持不变。使用查看链条查看每一步或停止链条。",
        },
      },
    ],
    success: {
      en: "Library shows a new video longer than the original, and the chain lists each finished step.",
      vi: "Thư viện có video mới dài hơn bản gốc và chuỗi liệt kê từng lần đã xong.",
      zh: "素材库显示一个比原视频更长的新视频，链条列出每个已完成的步骤。",
    },
    troubleshoot: [
      {
        q: { en: "Why is Extend video greyed out?", vi: "Vì sao nút Kéo dài video bị mờ?", zh: "为什么延长视频呈灰色不可用？" },
        a: {
          en: "Read the line under the button. Common reasons: the account that made the video was removed, the video was made before this version saved its Muse conversation, or a newer video now continues that conversation. Make a new video, or extend the newest one.",
          vi: "Đọc dòng chữ dưới nút. Lý do hay gặp: tài khoản tạo video đã bị xoá, video được tạo trước khi bản này lưu hội thoại Muse, hoặc đã có video mới hơn nối tiếp hội thoại đó. Hãy tạo video mới hoặc kéo dài video mới nhất.",
          zh: "阅读按钮下方的文字。常见原因：制作视频的账号已被移除、视频是在此版本保存其 Muse 对话之前制作的，或者现在有一个更新的视频继续了该对话。请制作一个新视频，或延长最新的那个。",
        },
      },
      {
        q: { en: "Does the account's run method matter?", vi: "Cách chạy của tài khoản có ảnh hưởng không?", zh: "账号的运行方式重要吗？" },
        a: {
          en: "Yes. A video keeps the way it was made: one made over HTTP continues over HTTP, one made through the Muse page continues through the page. Keep the account on Auto and both work; the app tells you if the current setting blocks it.",
          vi: "Có. Video giữ cách nó được tạo: video tạo qua HTTP thì kéo dài qua HTTP, video tạo qua giao diện Muse thì kéo dài qua giao diện. Để tài khoản ở Tự động thì cả hai đều chạy; nếu cài đặt hiện tại chặn, app sẽ báo.",
          zh: "重要。视频保留其制作方式：通过 HTTP 制作的通过 HTTP 继续，通过 Muse 页面制作的通过页面继续。让账号保持自动，两种方式都可以工作；如果当前设置阻止它，应用会告诉你。",
        },
      },
      {
        q: { en: "The join between steps is not smooth.", vi: "Chỗ nối giữa các lần chưa liền mạch.", zh: "步骤之间的衔接不流畅。" },
        a: {
          en: "Muse decides each continuation, so a seamless join is not guaranteed. Try Auto for the same scene, or describe the next moment more precisely.",
          vi: "Muse tự quyết định từng đoạn nối, nên không bảo đảm mọi chỗ nối đều liền. Thử Tự động để giữ cùng cảnh, hoặc mô tả khoảnh khắc tiếp theo cụ thể hơn.",
          zh: "Muse 决定每次的延续，因此不能保证无缝衔接。尝试自动以保持同一场景，或更精确地描述下一个瞬间。",
        },
      },
    ],
    related: ["library", "edit-video", "create-video", "accounts-and-limits"],
    appRoute: "/library",
    updated: "2026-11-03",
  },
];

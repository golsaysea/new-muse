import type { DocArticle } from "../types";
import { FACTS } from "../facts";

export const DOCS_STUDIO: DocArticle[] = [
  {
    slug: "create-image",
    chapter: "studio",
    order: 1,
    title: { en: "Create an image", vi: "Tạo ảnh", zh: "创建图片" },
    summary: {
      en: "Create an image from a clear description in Studio, follow its progress, and find the finished file on your PC.",
      vi: "Tạo ảnh từ mô tả trong Studio, theo dõi tiến trình và tìm tệp kết quả trên máy để dùng cho công việc của bạn.",
      zh: "在工作室中根据清晰的描述创建图片，跟进进度，并在你的电脑上找到完成的文件。",
    },
    before: [
      {
        en: "Have a Muse account ready with usage limit remaining.",
        vi: "Có tài khoản Muse sẵn sàng và còn hạn mức.",
        zh: "准备好一个还有可用额度的 Muse 账号。",
      },
      {
        en: "Check that your library folder has room for new files.",
        vi: "Kiểm tra thư mục thư viện còn chỗ cho tệp mới.",
        zh: "检查你的素材库文件夹是否有空间存放新文件。",
      },
    ],
    steps: [
      {
        title: { en: "1. Select Image", vi: "1. Chọn Ảnh", zh: "1. 选择图片" },
        body: {
          en: "Open Studio, choose Image, and use the text creation mode for a new image. For editing an existing picture, see [Reference files](/docs/reference-files).",
          vi: "Mở Studio, chọn Ảnh rồi chọn Từ chữ để tạo ảnh mới. Nếu muốn sửa ảnh có sẵn, xem [Tệp tham chiếu](/docs/reference-files).",
          zh: "打开工作室，选择图片，并使用文字创作模式创建新图片。如需编辑已有图片，请参阅[参考文件](/docs/reference-files)。",
        },
        shot: "studio-image",
      },
      {
        title: { en: "2. Describe the result", vi: "2. Mô tả kết quả", zh: "2. 描述想要的结果" },
        body: {
          en: "Describe the subject, setting, light, and style. For a shop photo, explain where the product should sit and what should be in the background.",
          vi: "Nêu chủ thể, bối cảnh, ánh sáng và phong cách. Với ảnh cho shop, hãy nói rõ sản phẩm đặt ở đâu và phông nền cần có gì.",
          zh: "描述主体、场景、光线和风格。如果是店铺照片，请说明产品应放在哪里，背景里应有什么。",
        },
      },
      {
        title: { en: "3. Send once", vi: "3. Gửi một lần", zh: "3. 只发送一次" },
        body: {
          en: "Choose an account or leave account selection automatic, then send the request. If no account is ready, the job waits in Queue. Do not send it again just because it is waiting.",
          vi: "Chọn tài khoản hoặc giữ Tự động rồi gửi yêu cầu. Nếu chưa có tài khoản sẵn sàng, lượt sẽ nằm trong Hàng chờ. Đừng gửi lại chỉ vì lượt đang chờ.",
          zh: "选择一个账号，或让账号选择保持自动，然后发送请求。如果没有账号就绪，任务会在队列中等待。不要因为它在等待就重复发送。",
        },
      },
      {
        title: { en: "4. Review the saved image", vi: "4. Xem ảnh đã lưu", zh: "4. 查看已保存的图片" },
        body: {
          en: `Open the finished result in Studio or Library. Images normally arrive as ${FACTS.media.imageFormat}, around ${FACTS.media.imageWidth}×${FACTS.media.imageHeight}; inspect the actual file before using it.`,
          vi: `Mở kết quả hoàn chỉnh trong Studio hoặc Thư viện. Ảnh thường có định dạng ${FACTS.media.imageFormat}, khoảng ${FACTS.media.imageWidth}×${FACTS.media.imageHeight}; hãy kiểm tra tệp thực tế trước khi dùng.`,
          zh: `打开工作室或素材库中已完成的结果。图片通常为 ${FACTS.media.imageFormat} 格式，尺寸约为 ${FACTS.media.imageWidth}×${FACTS.media.imageHeight}；使用前请检查实际文件。`,
        },
      },
    ],
    success: {
      en: "The job finishes, its image opens, and the downloaded file appears in Library.",
      vi: "Lượt hoàn tất, bạn mở được ảnh và tệp đã tải xuất hiện trong Thư viện.",
      zh: "任务完成，图片可以打开，下载的文件会出现在素材库中。",
    },
    troubleshoot: [
      {
        q: { en: "Why is the job waiting?", vi: "Vì sao lượt vẫn đang chờ?", zh: "为什么任务一直在等待？" },
        a: {
          en: "Check Accounts for a ready account with remaining usage limit and a working proxy. Also check whether other jobs are using the available parallel slots.",
          vi: "Kiểm tra có tài khoản sẵn sàng, còn hạn mức và proxy hoạt động không. Các lượt khác cũng có thể đang dùng hết số việc chạy song song.",
          zh: "在账号页面检查是否有就绪的账号、剩余可用额度以及可用的代理。还要检查其他任务是否占用了可用的并行名额。",
        },
      },
      {
        q: {
          en: "The result is not what I wanted. What should I change?",
          vi: "Ảnh chưa đúng ý thì nên sửa gì?",
          zh: "结果不是我想要的。我应该改什么？",
        },
        a: {
          en: "Make the description more specific or attach a reference image. Sending another request creates another job and uses your Muse usage limit.",
          vi: "Viết mô tả cụ thể hơn hoặc thêm ảnh tham chiếu. Gửi yêu cầu mới sẽ tạo lượt mới và dùng hạn mức Muse của bạn.",
          zh: "把描述写得更具体，或附上一张参考图片。再次发送请求会创建另一个任务，并消耗你的 Muse 可用额度。",
        },
      },
    ],
    related: ["reference-files", "queue", "library"],
    appRoute: "/studio",
    updated: "2026-11-02",
  },
  {
    slug: "create-video",
    chapter: "studio",
    order: 2,
    title: { en: "Create a video", vi: "Tạo video", zh: "创建视频" },
    summary: {
      en: "Describe a short video in Studio, submit it to Muse, and review the finished clip before using it in your project.",
      vi: "Mô tả video ngắn trong Studio, gửi yêu cầu đến Muse và xem lại clip hoàn chỉnh trước khi dùng cho dự án của bạn.",
      zh: "在工作室中描述一段短视频，将其提交给 Muse，并在用于你的项目之前查看完成的片段。",
    },
    before: [
      {
        en: "Have a ready Muse account with usage limit remaining.",
        vi: "Có tài khoản Muse sẵn sàng và còn hạn mức.",
        zh: "准备好一个就绪且还有可用额度的 Muse 账号。",
      },
      {
        en: "Plan one short scene and make room for the downloaded video.",
        vi: "Chuẩn bị một cảnh ngắn và chỗ trống để lưu video.",
        zh: "规划一个短场景，并为下载的视频留出空间。",
      },
    ],
    steps: [
      {
        title: { en: "1. Select Video", vi: "1. Chọn Video", zh: "1. 选择视频" },
        body: {
          en: "Open Studio and select Video. Use the text creation mode to start from a description rather than an existing image or MP4.",
          vi: "Mở Studio và chọn Video. Chọn Từ chữ để bắt đầu bằng mô tả thay vì dùng ảnh hoặc MP4 có sẵn.",
          zh: "打开工作室并选择视频。使用文字创作模式，从描述开始，而不是从已有图片或 MP4 开始。",
        },
        shot: "studio-video",
      },
      {
        title: { en: "2. Describe one short scene", vi: "2. Mô tả một cảnh ngắn", zh: "2. 描述一个短场景" },
        body: FACTS.media.durationNote,
      },
      {
        title: { en: "3. Send and follow progress", vi: "3. Gửi và theo dõi", zh: "3. 发送并跟进进度" },
        body: {
          en: "Choose an account or automatic selection, then send once. Follow the job in Studio or Queue. If it needs review, inspect it instead of submitting a duplicate.",
          vi: "Chọn tài khoản hoặc Tự động rồi gửi một lần. Theo dõi lượt trong Studio hoặc Hàng chờ. Nếu lượt cần kiểm tra, hãy mở chi tiết thay vì gửi trùng.",
          zh: "选择一个账号或自动选择，然后只发送一次。在工作室或队列中跟进任务。如果任务需要检查，请查看它，而不是提交重复任务。",
        },
      },
      {
        title: { en: "4. Play the finished clip", vi: "4. Phát clip hoàn chỉnh", zh: "4. 播放完成的片段" },
        body: {
          en: `Open the result and check motion, framing, and sound. Typical output is ${FACTS.media.videoWidth}×${FACTS.media.videoHeight} with ${FACTS.media.videoCodec}. Find the saved file in Library.`,
          vi: `Mở kết quả để kiểm tra chuyển động, khung hình và âm thanh. Tệp thường có kích thước ${FACTS.media.videoWidth}×${FACTS.media.videoHeight}, dùng ${FACTS.media.videoCodec}. Tìm tệp đã lưu trong Thư viện.`,
          zh: `打开结果，检查动作、构图和声音。典型输出为 ${FACTS.media.videoWidth}×${FACTS.media.videoHeight}，使用 ${FACTS.media.videoCodec}。在素材库中找到已保存的文件。`,
        },
      },
    ],
    success: {
      en: "The finished clip plays in the app and its downloaded file is available in Library.",
      vi: "Clip hoàn chỉnh phát được trong app và tệp đã tải có trong Thư viện.",
      zh: "完成的片段可以在应用中播放，下载的文件可在素材库中使用。",
    },
    troubleshoot: [
      {
        q: {
          en: "Why is the clip shorter than the story I described?",
          vi: "Vì sao clip ngắn hơn câu chuyện tôi mô tả?",
          zh: "为什么片段比我描述的故事短？",
        },
        a: FACTS.media.durationNote,
      },
      {
        q: {
          en: "An image-to-video or editing option is unavailable. Why?",
          vi: "Vì sao tuỳ chọn ảnh thành video hoặc sửa video chưa dùng được?",
          zh: "图片转视频或编辑选项不可用。为什么？",
        },
        a: {
          en: "Some actions depend on what the current Muse version supports. Follow the app's notice rather than repeatedly resending the request.",
          vi: "Một số thao tác phụ thuộc khả năng của phiên bản Muse hiện tại. Làm theo thông báo trong app thay vì gửi lại nhiều lần.",
          zh: "某些操作取决于当前 Muse 版本支持的功能。请遵循应用的提示，而不是反复重新发送请求。",
        },
      },
    ],
    related: ["edit-video", "extend-video", "reference-files", "library"],
    appRoute: "/studio",
    updated: "2026-11-03",
  },
  {
    slug: "edit-video",
    chapter: "studio",
    order: 3,
    title: { en: "Edit a video", vi: "Sửa video", zh: "编辑视频" },
    summary: {
      en: "Attach an MP4 in Studio, describe the change in words, and Muse returns a new edited video while your original file stays as it was.",
      vi: "Đính một tệp MP4 trong Studio, viết rõ muốn sửa gì; Muse trả về video mới đã sửa, tệp gốc của bạn vẫn giữ nguyên.",
      zh: "在工作室中附上一个 MP4，用文字描述要做的更改，Muse 会返回一个新编辑的视频，而你的原始文件保持不变。",
    },
    before: [
      {
        en: "Have a ready Muse account with usage limit remaining.",
        vi: "Có tài khoản Muse sẵn sàng và còn hạn mức.",
        zh: "准备好一个就绪且还有可用额度的 Muse 账号。",
      },
      {
        en: "Keep the MP4 you want to change on your PC (a short clip works best).",
        vi: "Có sẵn tệp MP4 muốn sửa trên máy (clip ngắn cho kết quả tốt nhất).",
        zh: "将你想更改的 MP4 保存在电脑上（短片段效果最好）。",
      },
    ],
    steps: [
      {
        title: { en: "1. Choose Video, then Edit video", vi: "1. Chọn Video, rồi Sửa video", zh: "1. 选择视频，然后选择编辑视频" },
        body: {
          en: "Open Studio and select Video. Open the creation method menu next to it and choose Edit video (MP4 → video).",
          vi: "Mở Studio và chọn Video. Mở menu cách tạo bên cạnh và chọn Sửa video (MP4 → video).",
          zh: "打开工作室并选择视频。打开它旁边的创作方式菜单，选择编辑视频（MP4 → 视频）。",
        },
        shot: "studio-video-edit",
      },
      {
        title: { en: "2. Attach the MP4", vi: "2. Đính tệp MP4", zh: "2. 附上 MP4" },
        body: {
          en: "Drag the MP4 into Studio or use the attach button. Check the small preview: it is the clip Muse will change. A video from Library can be attached the same way.",
          vi: "Kéo tệp MP4 vào Studio hoặc bấm nút đính kèm. Xem ô xem trước nhỏ: đó là clip Muse sẽ sửa. Video trong Thư viện cũng đính được theo cách này.",
          zh: "将 MP4 拖入工作室，或使用附件按钮。检查小预览图：这就是 Muse 将要更改的片段。素材库中的视频也可以用同样方式附加。",
        },
      },
      {
        title: { en: "3. Say what should change", vi: "3. Ghi rõ muốn đổi gì", zh: "3. 说明应该更改什么" },
        body: {
          en: "Write one clear change, for example “make the light warmer and add a slow push-in at the end”. Name what must stay the same, such as the product or the person.",
          vi: "Viết một thay đổi rõ ràng, ví dụ “làm ánh sáng ấm hơn và thêm cảnh đẩy máy chậm ở cuối”. Ghi luôn phần cần giữ nguyên, như sản phẩm hay nhân vật.",
          zh: "写明一个清晰的更改，例如“让光线更暖，并在结尾加上缓慢推镜”。说明什么必须保持不变，例如产品或人物。",
        },
      },
      {
        title: { en: "4. Send once and compare", vi: "4. Gửi một lần và so sánh", zh: "4. 只发送一次并对比" },
        body: {
          en: "Send, follow the job in Studio or Queue, then play the new clip next to the original. The edited video is a new file in Library; the original is never overwritten.",
          vi: "Gửi, theo dõi lượt trong Studio hoặc Hàng chờ, rồi phát clip mới cạnh bản gốc. Video đã sửa là tệp mới trong Thư viện; bản gốc không bị ghi đè.",
          zh: "发送后，在工作室或队列中跟进任务，然后将新片段与原片并排播放。编辑后的视频是素材库中的一个新文件；原文件永远不会被覆盖。",
        },
      },
    ],
    success: {
      en: "A new edited clip plays in the app, appears in Library, and your original MP4 is unchanged.",
      vi: "Clip mới đã sửa phát được trong app, có trong Thư viện và tệp MP4 gốc của bạn vẫn nguyên vẹn.",
      zh: "一个新的已编辑片段可以在应用中播放，出现在素材库中，而你的原始 MP4 保持不变。",
    },
    troubleshoot: [
      {
        q: { en: "The app refuses my file. Why?", vi: "App không nhận tệp của tôi, vì sao?", zh: "应用拒绝了我的文件。为什么？" },
        a: {
          en: "Edit video takes MP4 files only. Convert other formats to MP4 first, and keep the clip short; a very large file can take longer to send.",
          vi: "Sửa video chỉ nhận tệp MP4. Hãy đổi định dạng khác sang MP4 trước và giữ clip ngắn; tệp quá lớn sẽ gửi lâu hơn.",
          zh: "编辑视频只接受 MP4 文件。请先将其他格式转换为 MP4，并保持片段较短；非常大的文件发送可能需要更长时间。",
        },
      },
      {
        q: { en: "Is editing the same as extending?", vi: "Sửa video có giống kéo dài không?", zh: "编辑和延长是一回事吗？" },
        a: {
          en: "No. Editing changes a clip you attach and returns a new clip. Extending continues a Muse video from Library and returns one longer video; see Extend a video.",
          vi: "Không. Sửa video thay đổi clip bạn đính kèm và trả về clip mới. Kéo dài nối tiếp một video Muse trong Thư viện và trả về một video dài hơn; xem bài Kéo dài video.",
          zh: "不是。编辑会更改你附上的片段，并返回一个新片段。延长会继续素材库中的一个 Muse 视频，并返回一个更长的视频；请参阅“延长视频”。",
        },
      },
      {
        q: { en: "The result changed more than I asked.", vi: "Kết quả đổi nhiều hơn tôi muốn.", zh: "结果的更改超出了我的要求。" },
        a: {
          en: "Ask for one change at a time and say what must stay the same. Muse decides the final look, so compare before you use the new clip.",
          vi: "Mỗi lần chỉ yêu cầu một thay đổi và ghi rõ phần cần giữ. Muse quyết định hình ảnh cuối cùng, nên hãy so sánh trước khi dùng clip mới.",
          zh: "一次只要求一个更改，并说明什么必须保持不变。Muse 决定最终效果，因此在使用新片段之前请先对比。",
        },
      },
    ],
    related: ["create-video", "extend-video", "reference-files", "library"],
    appRoute: "/studio",
    updated: "2026-11-03",
  },
  {
    slug: "ask-and-research",
    chapter: "studio",
    order: 4,
    title: { en: "Ask and research", vi: "Hỏi đáp và tìm hiểu tài liệu", zh: "提问与研究" },
    summary: {
      en: "Ask Muse a question or attach research files in Studio, then read the answer and continue the same conversation.",
      vi: "Đặt câu hỏi hoặc đính kèm tài liệu trong Studio, đọc câu trả lời của Muse rồi hỏi tiếp trong cùng hội thoại.",
      zh: "在工作室中向 Muse 提问或附上研究文件，然后阅读回答并继续同一对话。",
    },
    before: [
      {
        en: "Have a ready Muse account and check that Ask is available.",
        vi: "Có tài khoản Muse sẵn sàng và kiểm tra chế độ Hỏi đáp dùng được.",
        zh: "准备好一个就绪的 Muse 账号，并检查提问功能是否可用。",
      },
      {
        en: "Prepare a clear question and any files you have permission to share with Muse.",
        vi: "Chuẩn bị câu hỏi rõ ràng và tài liệu bạn được phép gửi cho Muse.",
        zh: "准备一个清晰的问题，以及任何你有权与 Muse 分享的文件。",
      },
      {
        en: "Consider a separate account for research because jobs on one account share its Muse memory.",
        vi: "Cân nhắc tài khoản riêng cho nghiên cứu vì các lượt trên cùng tài khoản dùng chung bộ nhớ Muse.",
        zh: "考虑为研究使用单独的账号，因为同一账号上的任务共享其 Muse 记忆。",
      },
    ],
    steps: [
      {
        title: { en: "1. Choose Ask", vi: "1. Chọn Hỏi đáp", zh: "1. 选择提问" },
        body: {
          en: `Open Studio in ${FACTS.productName} and select Ask. Choose the account you want to use for this conversation.`,
          vi: `Mở Studio trong ${FACTS.productName}, chọn Hỏi đáp rồi chọn tài khoản bạn muốn dùng cho hội thoại này.`,
          zh: `在 ${FACTS.productName} 中打开工作室并选择提问。选择你想用于此对话的账号。`,
        },
        shot: "studio-ask",
      },
      {
        title: { en: "2. Give context and attach files", vi: "2. Nêu bối cảnh và thêm tệp", zh: "2. 提供背景并附上文件" },
        body: {
          en: "Explain the task and the format you need. For example, ask for a short summary of a sales report. Attach relevant files and check their names before sending.",
          vi: "Nêu công việc và cách trình bày bạn cần. Ví dụ, nhờ tóm tắt ngắn báo cáo bán hàng. Đính kèm tài liệu liên quan và kiểm tra tên tệp trước khi gửi.",
          zh: "说明任务和你需要的格式。例如，要求对一份销售报告做简短总结。附上相关文件，并在发送前检查它们的文件名。",
        },
      },
      {
        title: { en: "3. Send and read the answer", vi: "3. Gửi và đọc câu trả lời", zh: "3. 发送并阅读回答" },
        body: {
          en: "Send once and wait for the answer, which opens as an article. Check important claims against your source material before using them.",
          vi: "Gửi một lần rồi chờ câu trả lời được trình bày dạng bài viết. Đối chiếu thông tin quan trọng với tài liệu gốc trước khi sử dụng.",
          zh: "只发送一次并等待回答，回答会以文章形式打开。在使用重要论断之前，请对照你的源材料进行核查。",
        },
      },
      {
        title: { en: "4. Continue or start fresh", vi: "4. Hỏi tiếp hoặc bắt đầu mới", zh: "4. 继续或重新开始" },
        body: {
          en: "Use the conversation continuation option for a follow-up. A conversation stays on the account that created it. Choose a new conversation when you want a separate thread.",
          vi: "Dùng tuỳ chọn tiếp hội thoại để hỏi thêm. Hội thoại chỉ chạy trên tài khoản đã tạo ra nó. Chọn Hỏi trong hội thoại mới khi muốn tách sang luồng khác.",
          zh: "使用继续对话选项进行追问。对话保留在创建它的账号上。当你想要一个单独的对话串时，选择新建对话。",
        },
      },
    ],
    success: {
      en: "You can read the answer and either continue its conversation or start a separate question.",
      vi: "Bạn đọc được câu trả lời và có thể hỏi tiếp trong hội thoại đó hoặc bắt đầu câu hỏi riêng.",
      zh: "你可以阅读回答，并继续其对话或开始一个单独的问题。",
    },
    troubleshoot: [
      {
        q: {
          en: "Why can I not switch accounts for a follow-up?",
          vi: "Vì sao tôi không đổi được tài khoản khi hỏi tiếp?",
          zh: "为什么我不能为追问切换账号？",
        },
        a: {
          en: "The conversation belongs to its original Muse account. Start a new conversation to use another account.",
          vi: "Hội thoại thuộc tài khoản Muse đã tạo ra nó. Hãy bắt đầu hội thoại mới nếu muốn dùng tài khoản khác.",
          zh: "对话属于其原始 Muse 账号。要使用另一个账号，请开始新对话。",
        },
      },
      {
        q: {
          en: "A file was refused. What should I check?",
          vi: "Tệp bị từ chối thì cần kiểm tra gì?",
          zh: "文件被拒绝了。我应该检查什么？",
        },
        a: {
          en: "Read the attachment warning and check the file type, size, and total attachments. A refused file is not included just because it was dropped into Studio.",
          vi: "Đọc cảnh báo đính kèm, kiểm tra loại tệp, dung lượng và tổng số tệp. Tệp bị từ chối sẽ không được gửi chỉ vì bạn đã thả vào Studio.",
          zh: "阅读附件警告，检查文件类型、大小和附件总数。被拒绝的文件不会仅仅因为它被拖入工作室就被包含进去。",
        },
      },
    ],
    related: ["reference-files", "accounts-and-limits", "privacy-and-data"],
    appRoute: "/studio",
    updated: "2026-11-02",
  },
  {
    slug: "reference-files",
    chapter: "studio",
    order: 5,
    title: { en: "Use reference files", vi: "Dùng tệp tham chiếu", zh: "使用参考文件" },
    summary: {
      en: "Attach reference images, video, or research files in the right Studio mode and check them before submitting a job.",
      vi: "Đính kèm ảnh tham chiếu, video hoặc tài liệu đúng chế độ trong Studio và kiểm tra tệp trước khi gửi yêu cầu.",
      zh: "在正确的工作室模式中附上参考图片、视频或研究文件，并在提交任务前检查它们。",
    },
    before: [
      {
        en: "Have local files you have permission to send to Muse.",
        vi: "Chuẩn bị tệp trên máy mà bạn được phép gửi cho Muse.",
        zh: "准备好你有权发送给 Muse 的本地文件。",
      },
      {
        en: "Have a ready account and decide whether you want image editing, video work, or questions about files.",
        vi: "Có tài khoản sẵn sàng và xác định bạn muốn sửa ảnh, làm video hay hỏi về tài liệu.",
        zh: "准备好一个就绪的账号，并决定你想要图片编辑、视频处理，还是针对文件提问。",
      },
    ],
    steps: [
      {
        title: { en: "1. Choose the right mode", vi: "1. Chọn đúng chế độ", zh: "1. 选择正确的模式" },
        body: {
          en: `In ${FACTS.productName} Studio, use Image for image editing, Video for video requests, or Ask for questions about documents. Select an editing mode when working from an existing image or MP4.`,
          vi: `Trong Studio của ${FACTS.productName}, chọn Ảnh để sửa ảnh, Video để làm video hoặc Hỏi đáp để hỏi về tài liệu. Chọn chế độ sửa phù hợp khi dùng ảnh hoặc MP4 có sẵn.`,
          zh: `在 ${FACTS.productName} 工作室中，使用图片进行图片编辑，使用视频进行视频请求，或使用提问就文档提问。从已有图片或 MP4 开始时，请选择编辑模式。`,
        },
      },
      {
        title: { en: "2. Attach the files", vi: "2. Đính kèm tệp", zh: "2. 附上文件" },
        body: {
          en: "Use the attachment control to choose reference images. For video editing, use the MP4 attachment action in the appropriate mode. In Ask, attach documents through its file control or drop them into Studio.",
          vi: "Dùng nút đính kèm để chọn ảnh tham chiếu. Khi sửa video, dùng Thêm video MP4 trong chế độ phù hợp. Với Hỏi đáp, dùng nút đính kèm tệp hoặc thả tài liệu vào Studio.",
          zh: "使用附件控件选择参考图片。对于视频编辑，在相应模式中使用 MP4 附件操作。在提问中，通过其文件控件附上文档，或将它们拖入工作室。",
        },
        shot: "studio-references",
      },
      {
        title: { en: "3. Check the attachment list", vi: "3. Kiểm tra danh sách đính kèm", zh: "3. 检查附件列表" },
        body: {
          en: "Check every thumbnail or filename and remove anything unrelated. Follow any size, count, or support warning. Do not assume all files from a multi-file drop were attached.",
          vi: "Kiểm tra từng ảnh thu nhỏ hoặc tên tệp, rồi bỏ tệp không liên quan. Làm theo cảnh báo về dung lượng, số lượng hoặc khả năng hỗ trợ. Đừng mặc định mọi tệp thả cùng lúc đều đã được đính kèm.",
          zh: "检查每个缩略图或文件名，并移除任何无关内容。遵循任何大小、数量或支持方面的警告。不要假设一次多文件拖放中的所有文件都已附上。",
        },
      },
      {
        title: { en: "4. Explain how to use them", vi: "4. Nói rõ cách dùng tệp", zh: "4. 说明如何使用它们" },
        body: {
          en: "Describe what should stay, what should change, or which question the files should answer. Send once, then review the result before making another request.",
          vi: "Nêu phần cần giữ, phần cần đổi hoặc câu hỏi cần trả lời từ tài liệu. Gửi một lần rồi xem kết quả trước khi tạo yêu cầu khác.",
          zh: "描述什么应该保留、什么应该更改，或文件应该回答哪个问题。只发送一次，然后在提出另一个请求之前查看结果。",
        },
      },
    ],
    success: {
      en: "The intended files are visible in the composer before sending, and the result reflects the requested edit or question.",
      vi: "Các tệp cần dùng hiện trong ô soạn trước khi gửi, và kết quả đáp ứng yêu cầu sửa hoặc câu hỏi của bạn.",
      zh: "目标文件在发送前可见于输入框中，结果反映了所要求的编辑或问题。",
    },
    troubleshoot: [
      {
        q: {
          en: "I dropped several images but not all appeared. Why?",
          vi: "Tôi thả nhiều ảnh nhưng không thấy đủ. Vì sao?",
          zh: "我拖入了几张图片，但并非全部都出现了。为什么？",
        },
        a: {
          en: "Media-mode drops can select only the first matching image. Use the attachment control to add more and check the visible list before sending.",
          vi: "Khi thả tệp ở chế độ tạo ảnh hoặc video, app có thể chỉ lấy ảnh phù hợp đầu tiên. Dùng nút đính kèm để thêm và kiểm tra danh sách trước khi gửi.",
          zh: "媒体模式的拖放可能只选择第一张匹配的图片。使用附件控件添加更多图片，并在发送前检查可见列表。",
        },
      },
      {
        q: {
          en: "My MP4 was not attached when I dropped it. What now?",
          vi: "Thả MP4 nhưng tệp không được đính kèm thì làm sao?",
          zh: "我拖入 MP4 时它没有被附上。现在怎么办？",
        },
        a: {
          en: "Choose the video-editing mode and use its MP4 attachment action. General media drops are not a substitute for that control.",
          vi: "Chọn chế độ Sửa video rồi dùng Thêm video MP4. Thả tệp vào vùng tạo ảnh hoặc video không thay thế thao tác này.",
          zh: "选择视频编辑模式，并使用其 MP4 附件操作。一般的媒体拖放不能替代该控件。",
        },
      },
      {
        q: {
          en: "Can I reuse a finished image?",
          vi: "Tôi có dùng lại ảnh đã tạo được không?",
          zh: "我可以重复使用已完成的图片吗？",
        },
        a: {
          en: "Yes. Open the image in Library and use its reference-image action to bring it back into Studio.",
          vi: "Có. Mở ảnh trong Thư viện rồi chọn Dùng làm ảnh tham chiếu để đưa ảnh trở lại Studio.",
          zh: "可以。在素材库中打开图片，使用其参考图片操作将它带回工作室。",
        },
      },
    ],
    related: ["create-image", "create-video", "ask-and-research", "library"],
    appRoute: "/studio",
    updated: "2026-11-02",
  },
];

from pathlib import Path

from docx import Document
from docx.enum.section import WD_SECTION
from docx.enum.table import WD_CELL_VERTICAL_ALIGNMENT, WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Inches, Pt, RGBColor


ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "docs" / "SignalEdge_User_Guide_New_User.docx"

BLUE = "1F4D78"
CYAN = "00A6C8"
DARK = "0B1722"
INK = "172033"
MUTED = "667085"
FILL_BLUE = "E8F1FA"
FILL_CYAN = "E6FBFF"
FILL_GREEN = "E9F8F0"
FILL_GOLD = "FFF7E0"
FILL_RED = "FDECEC"
FILL_GRAY = "F5F7FA"
BORDER = "CAD6E2"


def set_cell_shading(cell, fill):
    tc_pr = cell._tc.get_or_add_tcPr()
    shd = tc_pr.find(qn("w:shd"))
    if shd is None:
        shd = OxmlElement("w:shd")
        tc_pr.append(shd)
    shd.set(qn("w:fill"), fill)


def set_cell_border(cell, color=BORDER, size="8"):
    tc = cell._tc
    tc_pr = tc.get_or_add_tcPr()
    borders = tc_pr.first_child_found_in("w:tcBorders")
    if borders is None:
        borders = OxmlElement("w:tcBorders")
        tc_pr.append(borders)
    for edge in ("top", "left", "bottom", "right"):
        tag = f"w:{edge}"
        element = borders.find(qn(tag))
        if element is None:
            element = OxmlElement(tag)
            borders.append(element)
        element.set(qn("w:val"), "single")
        element.set(qn("w:sz"), size)
        element.set(qn("w:space"), "0")
        element.set(qn("w:color"), color)


def set_cell_width(cell, width_in):
    tc_pr = cell._tc.get_or_add_tcPr()
    width = tc_pr.find(qn("w:tcW"))
    if width is None:
        width = OxmlElement("w:tcW")
        tc_pr.append(width)
    width.set(qn("w:w"), str(int(width_in * 1440)))
    width.set(qn("w:type"), "dxa")


def set_table_geometry(table, widths):
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = False
    for row in table.rows:
        for idx, cell in enumerate(row.cells):
            set_cell_width(cell, widths[idx])
            cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
            set_cell_border(cell)


def para(cell, text="", bold=False, size=10, color=INK, align=None):
    p = cell.paragraphs[0] if cell.paragraphs else cell.add_paragraph()
    p.alignment = align or WD_ALIGN_PARAGRAPH.LEFT
    p.paragraph_format.space_after = Pt(2)
    run = p.add_run(text)
    run.bold = bold
    run.font.size = Pt(size)
    run.font.color.rgb = RGBColor.from_string(color)
    return p


def add_body(doc, text, bold=False, color=INK):
    p = doc.add_paragraph()
    p.paragraph_format.space_after = Pt(6)
    p.paragraph_format.line_spacing = 1.25
    r = p.add_run(text)
    r.bold = bold
    r.font.size = Pt(11)
    r.font.color.rgb = RGBColor.from_string(color)
    return p


def add_bullet(doc, text):
    p = doc.add_paragraph(style="List Bullet")
    p.paragraph_format.space_after = Pt(4)
    p.paragraph_format.line_spacing = 1.25
    run = p.add_run(text)
    run.font.size = Pt(10.5)
    run.font.color.rgb = RGBColor.from_string(INK)
    return p


def add_number(doc, text):
    p = doc.add_paragraph(style="List Number")
    p.paragraph_format.space_after = Pt(4)
    p.paragraph_format.line_spacing = 1.25
    run = p.add_run(text)
    run.font.size = Pt(10.5)
    run.font.color.rgb = RGBColor.from_string(INK)
    return p


def add_callout(doc, title, body, fill=FILL_CYAN, accent=CYAN):
    table = doc.add_table(rows=1, cols=1)
    set_table_geometry(table, [6.5])
    cell = table.cell(0, 0)
    set_cell_shading(cell, fill)
    set_cell_border(cell, accent, "12")
    para(cell, title, bold=True, size=11, color=BLUE)
    p = cell.add_paragraph()
    p.paragraph_format.space_after = Pt(2)
    p.paragraph_format.line_spacing = 1.2
    r = p.add_run(body)
    r.font.size = Pt(10)
    r.font.color.rgb = RGBColor.from_string(INK)
    doc.add_paragraph()


def add_section_title(doc, title, kicker=None):
    h = doc.add_heading(title, level=1)
    h.paragraph_format.space_before = Pt(18)
    h.paragraph_format.space_after = Pt(8)
    if kicker:
        p = doc.add_paragraph()
        p.paragraph_format.space_after = Pt(8)
        r = p.add_run(kicker)
        r.font.size = Pt(10)
        r.font.color.rgb = RGBColor.from_string(MUTED)


def add_cards(doc, cards):
    table = doc.add_table(rows=0, cols=2)
    set_table_geometry(table, [3.18, 3.18])
    for i in range(0, len(cards), 2):
        row = table.add_row()
        for col in range(2):
            cell = row.cells[col]
            if i + col >= len(cards):
                set_cell_shading(cell, "FFFFFF")
                continue
            title, body, fill = cards[i + col]
            set_cell_shading(cell, fill)
            set_cell_border(cell)
            para(cell, title, bold=True, size=11, color=BLUE)
            p = cell.add_paragraph()
            p.paragraph_format.space_after = Pt(4)
            p.paragraph_format.line_spacing = 1.18
            r = p.add_run(body)
            r.font.size = Pt(9.5)
            r.font.color.rgb = RGBColor.from_string(INK)
    doc.add_paragraph()


def add_matrix(doc, headers, rows, widths, header_fill=FILL_BLUE):
    table = doc.add_table(rows=1, cols=len(headers))
    set_table_geometry(table, widths)
    hdr = table.rows[0].cells
    for i, header in enumerate(headers):
        set_cell_shading(hdr[i], header_fill)
        para(hdr[i], header, bold=True, size=9.5, color=BLUE, align=WD_ALIGN_PARAGRAPH.CENTER)
    for row_data in rows:
        row = table.add_row().cells
        for i, text in enumerate(row_data):
            set_cell_shading(row[i], "FFFFFF")
            p = row[i].paragraphs[0]
            p.paragraph_format.space_after = Pt(2)
            p.paragraph_format.line_spacing = 1.15
            r = p.add_run(str(text))
            r.font.size = Pt(9.2)
            r.font.color.rgb = RGBColor.from_string(INK)
    doc.add_paragraph()
    return table


def setup_document():
    doc = Document()
    section = doc.sections[0]
    section.top_margin = Inches(0.75)
    section.bottom_margin = Inches(0.75)
    section.left_margin = Inches(0.85)
    section.right_margin = Inches(0.85)
    section.header_distance = Inches(0.35)
    section.footer_distance = Inches(0.35)

    styles = doc.styles
    normal = styles["Normal"]
    normal.font.name = "Calibri"
    normal.font.size = Pt(11)
    normal.font.color.rgb = RGBColor.from_string(INK)
    normal.paragraph_format.space_after = Pt(6)
    normal.paragraph_format.line_spacing = 1.25

    for style_name, size, color, before, after in [
        ("Heading 1", 16, BLUE, 18, 10),
        ("Heading 2", 13, BLUE, 14, 7),
        ("Heading 3", 12, "1F4D78", 10, 5),
    ]:
        style = styles[style_name]
        style.font.name = "Calibri"
        style.font.size = Pt(size)
        style.font.bold = True
        style.font.color.rgb = RGBColor.from_string(color)
        style.paragraph_format.space_before = Pt(before)
        style.paragraph_format.space_after = Pt(after)

    header = section.header.paragraphs[0]
    header.text = "SignalEdge | Hướng dẫn user mới"
    header.runs[0].font.size = Pt(9)
    header.runs[0].font.color.rgb = RGBColor.from_string(MUTED)
    return doc


def build():
    doc = setup_document()
    OUT.parent.mkdir(parents=True, exist_ok=True)

    title = doc.add_paragraph()
    title.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r = title.add_run("SignalEdge User Guide")
    r.bold = True
    r.font.size = Pt(28)
    r.font.color.rgb = RGBColor.from_string(BLUE)

    subtitle = doc.add_paragraph()
    subtitle.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r = subtitle.add_run("Hướng dẫn trực quan cho user mới: xem thị trường, lập watchlist, đọc tín hiệu và thao tác an toàn")
    r.font.size = Pt(12)
    r.font.color.rgb = RGBColor.from_string(MUTED)

    add_callout(
        doc,
        "Mục tiêu của tài liệu",
        "Sau 10 phút đọc, user mới có thể đăng nhập, tạo danh mục theo dõi, đọc Market Insight, xem chart, hiểu score/tín hiệu scanner và biết khi nào nên chờ xác nhận thay vì hành động với dữ liệu chưa đủ.",
        fill=FILL_CYAN,
    )

    add_cards(doc, [
        ("1. Market Insight", "Đọc bức tranh thị trường trước: dòng tiền, trạng thái VNIndex/crypto, khối ngoại, tự doanh và độ đồng thuận đa khung.", FILL_BLUE),
        ("2. Watchlist", "Thêm mã cổ phiếu/crypto để theo dõi riêng. Tài khoản Free tạo danh mục; Pro trở lên xem thêm thông tin scanner nếu có.", FILL_GREEN),
        ("3. Chart", "Xem nến, volume, vùng giá, tín hiệu LOCKED/WAIT và nguồn dữ liệu hiện tại.", FILL_GRAY),
        ("4. Scanner", "Lọc cơ hội theo score, A+/A, MTF, BOS/FVG/SMC và chất lượng dữ liệu.", FILL_GOLD),
    ])

    add_section_title(doc, "Bản đồ màn hình", "Hiểu nhanh khu vực nào dùng để làm gì.")
    add_matrix(
        doc,
        ["Khu vực", "User dùng để làm gì", "Cần chú ý"],
        [
            ("Top ticker", "Xem nhanh VNINDEX, VN30, BTC, ETH và trạng thái thị trường.", "Chỉ là điều kiện nền; không thay thế tín hiệu riêng của từng mã."),
            ("Sidebar", "Chuyển module: dashboard, watchlist, chart, scanner, security/settings.", "Nên bắt đầu từ Market Insight rồi mới sang Watchlist/Scanner."),
            ("Market Insight", "Biết dòng tiền vào đâu, khối ngoại/tự doanh mua bán, thị trường MIXED/BULL/BEAR.", "Nguồn enrichment chỉ bổ trợ; scanner không phụ thuộc vào feed research."),
            ("Watchlist", "Theo dõi mã user tự chọn, kể cả mã chưa đạt điều kiện scanner.", "Free chỉ tạo danh mục; Pro xem tín hiệu scanner nếu có."),
            ("Chart", "Đọc nến, volume, vùng entry, SL/TP, trạng thái LOCKED/WAIT.", "Nên xem khung 1M/1W/D1 trước khi xuống H4."),
            ("Trade Plan", "Tóm tắt side, entry, SL, TP, R:R và trạng thái vào lệnh.", "Chỉ hành động khi dữ liệu và tín hiệu đã xác nhận."),
        ],
        [1.25, 3.0, 2.25],
    )

    add_section_title(doc, "Quy trình 5 bước mỗi ngày", "Một workflow gọn để user mới không bị rối.")
    for item in [
        "Mở Market Insight để xem thị trường đang BULL, BEAR hay MIXED.",
        "Kiểm tra dòng tiền: khối ngoại, tự doanh, top buy/top sell và lịch sử 1D/7D/28D.",
        "Mở Watchlist của mình, thêm các mã cần theo dõi và ưu tiên mã có thanh khoản tốt.",
        "Mở chart từng mã: xem 1M/1W để biết xu hướng lớn, D1 để biết setup, H4 để canh entry.",
        "Chỉ xem Scanner/Trade Plan như lớp xác nhận cuối; không vào lệnh khi trạng thái WAIT hoặc data risk.",
    ]:
        add_number(doc, item)

    add_callout(
        doc,
        "Nguyên tắc vàng",
        "Market Insight trả lời 'thị trường có ủng hộ không?'. Watchlist trả lời 'tôi đang theo dõi mã nào?'. Scanner trả lời 'mã nào đủ điều kiện hệ thống?'. Chart và Trade Plan trả lời 'nếu hành động thì rủi ro/lợi nhuận ra sao?'.",
        fill=FILL_GREEN,
        accent="22A06B",
    )

    doc.add_page_break()
    add_section_title(doc, "Cách đọc tín hiệu và score", "Dùng ngôn ngữ đơn giản để tránh hiểu sai.")
    add_matrix(
        doc,
        ["Nhãn", "Ý nghĩa", "Hành động phù hợp"],
        [
            ("A+", "Tín hiệu mạnh nhất: điểm cao, nhiều điều kiện đồng thuận, ưu tiên xem đầu tiên.", "Chỉ cân nhắc khi có plan rõ entry/SL/TP và data không bị cảnh báo."),
            ("A", "Đang theo dõi tốt nhưng có thể thiếu một lớp xác nhận.", "Đưa vào watchlist, đợi entry hoặc thêm xác nhận khung thấp."),
            ("B/C", "Chưa đủ chất lượng để ưu tiên.", "Theo dõi tiếp, không nên vào lệnh theo cảm tính."),
            ("WAIT ENTRY", "Setup có thể đang hình thành nhưng chưa đến điểm vào.", "Chờ tín hiệu mới, không đuổi giá."),
            ("LOCKED", "Tín hiệu chỉ mở khóa với gói phù hợp hoặc khi đủ điều kiện hiển thị.", "Nâng cấp hoặc xem bản preview nếu là Free."),
            ("DATA RISK", "Nguồn dữ liệu thiếu, trễ, fallback hoặc chưa đủ nến.", "Không sử dụng để ra quyết định thực chiến."),
        ],
        [1.2, 2.7, 2.6],
    )

    add_cards(doc, [
        ("Score cao không có nghĩa là chắc thắng", "Score giúp xếp hạng cơ hội. User vẫn phải xem xu hướng, vùng giá, R:R và tín hiệu xác nhận.", FILL_GOLD),
        ("MTF là lớp lọc quan trọng", "1M/1W/D1/H4 càng đồng thuận thì setup càng sạch. Nếu khung lớn ngược chiều, nên giảm ưu tiên.", FILL_BLUE),
        ("SMC là bổ trợ cấu trúc", "BOS, OB, FVG, sweep giúp đọc ngữ cảnh dòng tiền; không nên dùng riêng lẻ.", FILL_GRAY),
        ("ML là lớp confidence", "ML/rule-calibrated giúp ranking và cảnh báo chất lượng, không phải robot tự động giao dịch.", FILL_GREEN),
    ])

    add_section_title(doc, "Watchlist cho user mới", "Danh mục riêng là nơi user bắt đầu trước khi dùng scanner nâng cao.")
    add_bullet(doc, "Có thể search và thêm cổ phiếu Việt Nam hoặc crypto vào danh mục theo dõi.")
    add_bullet(doc, "Tài khoản Free: tạo danh mục, xem thông tin cơ bản và theo dõi mã mình quan tâm.")
    add_bullet(doc, "Tài khoản Pro trở lên: nếu mã có đủ dữ liệu, app hiện thêm thông tin scanner, score, trạng thái và tín hiệu.")
    add_bullet(doc, "Nên chia watchlist theo mục đích: 'Canh mua', 'Đang giữ', 'Theo dõi sau', 'Crypto', 'VN30'.")
    add_bullet(doc, "Không xóa mã chỉ vì hôm nay chưa có tín hiệu; watchlist là nơi theo dõi qua nhiều ngày.")

    add_section_title(doc, "Market Insight: dùng sao cho đúng", "Đây là bản đồ thị trường, không phải nút vào lệnh.")
    add_matrix(
        doc,
        ["Thành phần", "Nên đọc như thế nào", "Cần tránh"],
        [
            ("Khối ngoại", "Xem net buy/sell, top buy, top sell và xu hướng 7D/28D.", "Không mua chỉ vì khối ngoại mua một phiên."),
            ("Tự doanh", "Dùng để đối chiếu với dòng tiền nội bộ và biến động ngành.", "Không coi là tín hiệu vào lệnh độc lập."),
            ("Breadth/MTF", "Cho biết độ rộng thị trường và đồng thuận nhiều khung.", "Không vào lệnh nếu thị trường MIXED và mã riêng chưa rõ."),
            ("Vietstock/24HMoney", "Nguồn bổ trợ thông tin ngành, dòng tiền, top mua bán.", "Không xem là feed thực thi lệnh nếu app gắn nhãn research."),
        ],
        [1.35, 3.0, 2.15],
    )

    doc.add_page_break()
    add_section_title(doc, "Checklist trước khi ra quyết định", "Danh sách này nên đọc mỗi khi thấy một tín hiệu hấp dẫn.")
    add_matrix(
        doc,
        ["Kiểm tra", "Đạt yêu cầu khi", "Nếu chưa đạt"],
        [
            ("Chất lượng dữ liệu", "Không có DATA RISK, fixture/synthetic = 0, nguồn dữ liệu rõ ràng.", "Bỏ qua hoặc chỉ để theo dõi."),
            ("Xu hướng lớn", "1M/1W ủng hộ hướng giao dịch hoặc có fallback được gắn nhãn rõ.", "Giảm ưu tiên, đợi thêm xác nhận."),
            ("Setup D1/H4", "Có BOS/FVG/OB/sweep hợp lý và không quá xa entry.", "Không đuổi giá."),
            ("R:R", "Kế hoạch có SL/TP và R:R hợp lý với phong cách user.", "Chỉnh lại plan hoặc bỏ qua."),
            ("Tin tức/thị trường", "Market Insight không cảnh báo dòng tiền quá xấu.", "Giảm tỷ trọng hoặc đứng quan sát."),
            ("Kỷ luật cá nhân", "Lệnh phù hợp vốn, rủi ro và thời gian theo dõi.", "Không giao dịch."),
        ],
        [1.45, 3.0, 2.05],
    )

    add_callout(
        doc,
        "Cảnh báo bắt buộc",
        "SignalEdge là công cụ phân tích và quản trị thông tin. Đây không phải khuyến nghị đầu tư. User cần tự chịu trách nhiệm với quyết định, vốn và rủi ro của mình.",
        fill=FILL_RED,
        accent="D92D20",
    )

    add_section_title(doc, "Lỗi thường gặp và cách xử lý", "Các tình huống user mới hay gặp.")
    add_matrix(
        doc,
        ["Tình huống", "Nguyên nhân thường gặp", "Cách xử lý"],
        [
            ("Không thấy tín hiệu scanner", "Tài khoản Free hoặc mã chưa đủ điều kiện.", "Dùng Watchlist trước; nâng Pro để xem scanner đầy đủ."),
            ("Trạng thái WAIT", "Setup chưa có entry xác nhận.", "Chờ nến đóng/xác nhận mới, không vào sớm."),
            ("Chart báo LOCKED", "Tính năng đang khóa theo gói.", "Xem preview hoặc nâng cấp gói phù hợp."),
            ("Data degraded", "Một số mã thiếu nến, API chậm, feed research chưa sẵn sàng.", "Đọc nhãn data; chỉ hành động với mã đủ dữ liệu."),
            ("127.0.0.1 không vào", "Server local chưa chạy hoặc port sai.", "Kiểm tra API health, reload trình duyệt, khởi động lại server."),
            ("Không thấy Market Insight mới", "Cache/ngày giao dịch chưa cập nhật hoặc nguồn phụ trợ chưa có dữ liệu.", "Reload, đợi lịch cập nhật, xem timestamp nguồn."),
        ],
        [1.45, 2.45, 2.6],
    )

    add_section_title(doc, "Phân quyền tài khoản", "Giúp user hiểu vì sao màn hình có thể khác nhau.")
    add_matrix(
        doc,
        ["Loại tài khoản", "Xem được", "Giới hạn"],
        [
            ("Free", "Tạo watchlist, xem dashboard cơ bản, preview một số tín hiệu cố định.", "Không xem scanner đầy đủ và nhiều lớp Pro."),
            ("Pro", "Scanner, score, tín hiệu, chart nâng cao, thông tin scanner cho watchlist.", "Vẫn cần tự quản trị rủi ro; không phải auto-trade."),
            ("Admin/Owner", "Quản lý user, gói, cấu hình scanner, security/audit.", "Chỉ dùng cho vận hành hệ thống."),
        ],
        [1.25, 3.1, 2.15],
    )

    add_callout(
        doc,
        "Cách học nhanh nhất",
        "Mỗi ngày chọn 5 mã trong Watchlist, đọc Market Insight trước, mở chart từng mã, ghi lại lý do 'theo dõi / bỏ qua / chờ xác nhận'. Sau 2 tuần user sẽ quen với ngôn ngữ của hệ thống và tránh được việc nhảy vào quá nhiều mã.",
        fill=FILL_CYAN,
    )

    add_section_title(doc, "Quick reference", "Tóm tắt một trang để user in hoặc ghim lại.")
    add_matrix(
        doc,
        ["Nếu thấy...", "Hãy hiểu là...", "Nên làm"],
        [
            ("A+ và MTF đồng thuận", "Cơ hội đang ưu tiên.", "Mở chart, xem R:R và đợi entry hợp lý."),
            ("Score cao nhưng WAIT", "Có thiết lập nhưng chưa có điểm vào.", "Thêm watchlist, đặt alert."),
            ("Market MIXED", "Thị trường chưa rõ hướng.", "Giảm tần suất, ưu tiên mã rất mạnh."),
            ("DATA RISK", "Dữ liệu không đủ sạch.", "Không thực chiến trên mã đó."),
            ("Khối ngoại/tự doanh mua mạnh", "Có dòng tiền bổ trợ.", "Dùng làm bộ lọc phụ, không thay thế setup."),
            ("Free chỉ thấy ít tín hiệu", "Hệ thống đang mở preview để trải nghiệm.", "Dùng watchlist và nâng cấp khi cần đủ scanner."),
        ],
        [1.6, 2.55, 2.35],
    )

    footer = doc.sections[0].footer.paragraphs[0]
    footer.alignment = WD_ALIGN_PARAGRAPH.CENTER
    footer.text = "SignalEdge - Hướng dẫn sử dụng cho user mới | Research only, không phải khuyến nghị đầu tư"
    footer.runs[0].font.size = Pt(8)
    footer.runs[0].font.color.rgb = RGBColor.from_string(MUTED)

    doc.save(OUT)
    print(str(OUT).encode("ascii", "backslashreplace").decode("ascii"))


if __name__ == "__main__":
    build()

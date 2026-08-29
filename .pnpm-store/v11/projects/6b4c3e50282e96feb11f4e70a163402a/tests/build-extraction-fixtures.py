import sys
from pathlib import Path

from docx import Document
from docx.shared import Inches
from openpyxl import Workbook
from PIL import Image, ImageDraw, ImageFont
from pptx import Presentation
from pptx.util import Inches as SlideInches
from reportlab.lib.pagesizes import A4
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen import canvas


def build(output_directory):
    output_directory.mkdir(parents=True, exist_ok=True)
    image_path = output_directory / "scan-budget.png"
    font_path = Path("C:/Windows/Fonts/arial.ttf")
    font = ImageFont.truetype(str(font_path), 52) if font_path.exists() else ImageFont.load_default()
    image = Image.new("RGB", (1600, 700), "white")
    draw = ImageDraw.Draw(image)
    draw.rectangle((35, 35, 1565, 665), outline="#0a6b60", width=5)
    draw.text((100, 170), "Budget approuve 2028 : 515000 dirhams", font=font, fill="black")
    draw.text((100, 300), "Approved maintenance budget: 620000 MAD", font=font, fill="black")
    image.save(image_path)

    arabic_path = output_directory / "scan-arabic.png"
    arabic_image = Image.new("RGB", (1600, 420), "white")
    arabic_draw = ImageDraw.Draw(arabic_image)
    arabic_text = "ميزانية الصيانة المعتمدة لسنة 2028"
    try:
        arabic_draw.text((1500, 170), arabic_text, font=font, fill="black", direction="rtl", language="ar", anchor="ra")
    except (KeyError, TypeError, ValueError):
        arabic_draw.text((100, 170), arabic_text, font=font, fill="black")
    arabic_image.save(arabic_path)

    pdf_path = output_directory / "rapport-budget.pdf"
    pdf = canvas.Canvas(str(pdf_path), pagesize=A4)
    pdf.drawString(72, 760, "Le budget approuve pour 2028 est de 515000 dirhams.")
    pdf.drawImage(ImageReader(str(image_path)), 72, 500, width=360, height=120)
    pdf.showPage()
    pdf.drawString(72, 760, "Cachet du service financier - validation officielle.")
    pdf.save()

    scanned_pdf = canvas.Canvas(str(output_directory / "scan-budget.pdf"), pagesize=A4)
    scanned_pdf.drawImage(ImageReader(str(image_path)), 45, 380, width=505, height=220)
    scanned_pdf.save()

    document = Document()
    document.add_heading("Procedure budgetaire", level=1)
    document.add_paragraph("Le montant de reference est de 515000 dirhams pour 2028.")
    document.add_paragraph("Cachet du service financier soumis a validation humaine.")
    document.add_picture(str(image_path), width=Inches(2.4))
    document.save(output_directory / "procedure-budget.docx")

    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Budget"
    sheet.append(["Annee", "Montant", "Devise"])
    sheet.append([2028, 515000, "MAD"])
    workbook.save(output_directory / "budget.xlsx")

    presentation = Presentation()
    slide = presentation.slides.add_slide(presentation.slide_layouts[6])
    textbox = slide.shapes.add_textbox(SlideInches(0.8), SlideInches(0.7), SlideInches(7), SlideInches(1))
    textbox.text_frame.text = "Budget 2028 approuve : 515000 dirhams"
    slide.shapes.add_picture(str(image_path), SlideInches(1), SlideInches(2), width=SlideInches(4))
    presentation.save(output_directory / "budget.pptx")


if __name__ == "__main__":
    build(Path(sys.argv[1]))

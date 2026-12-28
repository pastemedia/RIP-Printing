"""Run against an isolated Electron process launched with --remote-debugging-port=9227."""
import sys
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
from PIL import Image,ImageDraw

spool = Path(sys.argv[1]) / "spool"
image = Image.new("RGBA", (800,500), "#203645")
draw = ImageDraw.Draw(image)
draw.ellipse((120,20,550,450), fill="#f47a30")
draw.polygon([(0,500),(400,200),(800,500)], fill="#2fa993")
asset = "12345678-1111-1111-1111-111111111111.png"
image.save(spool/asset)
with sync_playwright() as session:
    page=session.chromium.connect_over_cdp('http://127.0.0.1:9227').contexts[0].pages[0]
    page.set_default_timeout(20000)
    page.select_option('[name=mode]','UV DTF')
    page.fill('[name=copies]','4')
    page.fill('[name=size]','260')
    page.select_option('[name=dpi]','72')
    expect(page.locator("#library option")).to_have_count(3)
    page.click('#rawOpen')
    assert '127.0.0.1:9100' in page.inner_text('#outputHelp')
    page.select_option('#vendor','BYHX')
    assert 'Printer Manager' in page.inner_text('#outputHelp')
    page.select_option('#vendor','Senyang')
    assert 'unconfirmed' in page.inner_text('#outputHelp')
    page.click('#dismiss')
    page.click('#save')
    page.fill('[name=copies]','0')
    page.click('#load')
    expect(page.locator("[name=copies]")).to_have_value("4")
    page.evaluate("file=>load({file,name:'Sunset.png'})",asset)
    assert '600 × 328' in page.inner_text('#measure')
    page.click('#queue')
    page.locator('.job').first.get_by_text("Queued", exact=True).wait_for()
    page.click('#hold')
    job = page.locator('.job').first
    job.get_by_text('Ready',exact=True).wait_for()
    assert 'Varnish' in job.inner_text()
    job.get_by_text("Native raster").click()
    page.fill("#inkOrder","K,C,M,Y,White,Varnish")
    page.select_option("#vertical","2")
    page.click("#encode")
    expect(page.locator("#rasterMessage")).to_contain_text("Saved ",timeout=60000)
    page.click("#rasterClose")
    job.get_by_text("Raster folder").wait_for()
    job.get_by_text("Send to RIP").click()
    assert 'RIIN' in page.inner_text('#outputHelp')
    page.click('#dismiss')
    page.click('#hold')
    job.get_by_text('Requeue').click()
    job.get_by_text('Cancel',exact=True).click()
    job.get_by_text('Cancelled',exact=True).wait_for()
    page.reload()
    job.get_by_text('Cancelled',exact=True).wait_for()
    print('Desktop queue, presets, rendering, cancellation and reload passed')

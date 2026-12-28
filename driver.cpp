// Windows system driver adapter. Input is top-down, opaque sRGB BGRX.
#include <windows.h>
#include <commdlg.h>
#include <stdio.h>
#include <stdint.h>

static int fail(const wchar_t* message) {
    MessageBoxW(NULL, message, L"Omega RIP & Print", MB_OK | MB_ICONERROR);
    return 1;
}

int main() {
    FILE* input = fopen("driver.rgb", "rb");
    uint32_t header[4];
    if (!input || fread(header, sizeof(header), 1, input) != 1 ||
        header[0] != 0x31474d4f || header[1] < 72 || header[1] > 1200 ||
        !header[2] || header[2] > 150000 || !header[3] || header[3] > 500)
        return fail(L"Invalid RGB spool header.");
    const int dpi = header[1], width = header[2], pages = header[3];
    PRINTDLGW dialog = {};
    dialog.lStructSize = sizeof(dialog);
    dialog.Flags = PD_RETURNDC | PD_NOPAGENUMS | PD_NOSELECTION |
                   PD_USEDEVMODECOPIESANDCOLLATE | PD_HIDEPRINTTOFILE;
    dialog.nCopies = 1;
    if (!PrintDlgW(&dialog)) return CommDlgExtendedError() ? fail(L"Print dialog failed.") : 2;
    HDC dc = dialog.hDC;
    const int dx = GetDeviceCaps(dc, LOGPIXELSX), dy = GetDeviceCaps(dc, LOGPIXELSY);
    const int destWidth = MulDiv(width, dx, dpi);
    if (destWidth <= 0 || destWidth > GetDeviceCaps(dc, HORZRES))
        return fail(L"Select a wider printable area in printer properties.");
    // Check every panel and total file length before sending the first page.
    _fseeki64(input, 0, SEEK_END);
    const long long bytes = _ftelli64(input);
    long long offset = 16;
    int heights[500];
    for (int n=0; n<pages; ++n) {
        _fseeki64(input, offset, SEEK_SET);
        if (fread(&heights[n],4,1,input)!=1 || heights[n]<=0 ||
            MulDiv(heights[n],dy,dpi)<=0 || MulDiv(heights[n],dy,dpi)>GetDeviceCaps(dc,VERTRES))
            return fail(L"Check the spool and select a longer printable area in printer properties.");
        offset += 4 + 4LL*width*heights[n];
        if (offset>bytes) return fail(L"Truncated RGB spool.");
    }
    if (offset!=bytes) return fail(L"Incorrect RGB spool size.");
    if (MessageBoxW(NULL,L"Print all panels at 100% from the printable origin? The Windows driver controls colour. No white, varnish or RIP screening will be sent.",L"Confirm RGB print",MB_YESNO | MB_DEFBUTTON2)!=IDYES) return 2;
    const int rows = 1500000/width;
    void* band = malloc(4ULL*rows*width);
    if (!band) return fail(L"Insufficient memory.");
    BITMAPINFO bitmap = {};
    bitmap.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
    bitmap.bmiHeader.biPlanes = 1;
    bitmap.bmiHeader.biBitCount = 32;
    bitmap.bmiHeader.biWidth = width;
    bitmap.bmiHeader.biCompression = BI_RGB;
    DOCINFOW doc = {};
    doc.cbSize = sizeof(doc);
    doc.lpszDocName = L"Omega RGB print";
    _fseeki64(input,16,SEEK_SET);
    if (StartDocW(dc,&doc)<=0) return fail(L"Windows rejected this job.");
    for (int n=0; n<pages; ++n) {
        if (StartPage(dc)<=0) goto error;
        _fseeki64(input,4,SEEK_CUR);
        SetStretchBltMode(dc,HALFTONE);
        SetBrushOrgEx(dc,0,0,NULL);
        for(int y=0; y<heights[n]; y+=rows) {
            int count = rows < heights[n]-y ? rows : heights[n]-y;
            if (fread(band,4*width,count,input)!=(size_t)count) goto error;
            bitmap.bmiHeader.biHeight=-count;
            int top=MulDiv(y,dy,dpi), bottom=MulDiv(y+count,dy,dpi);
            if (bottom==top) continue;
            if (StretchDIBits(dc,0,top,destWidth,bottom-top,0,0,width,count,band,&bitmap,DIB_RGB_COLORS,SRCCOPY)<=0) goto error;
        }
        if (EndPage(dc)<=0) goto error;
    }
    if (EndDoc(dc)<=0) return fail(L"Check Windows print queue before retrying.");
    DeleteDC(dc);
    free(band);
    fclose(input);
    return 0;
error:
    AbortDoc(dc);
    return fail(L"Print interrupted. Check the Windows queue before retrying.");
}

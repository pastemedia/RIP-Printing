// Windows pass-through for a printer-ready file produced by the machine's RIP.
// Never submit image/plate data, a firmware file, or a guessed board protocol.
#include <windows.h>
#include <winspool.h>
#include <stdio.h>

static int fail(const wchar_t *message) {
    MessageBoxW(NULL,message,L"Omega • RAW print",MB_OK|MB_ICONERROR);
    return 1;
}
int wmain(int argc,wchar_t **argv) {
    if(argc!=3) return 1;
    const wchar_t *ext=wcsrchr(argv[2],L'.');
    if(!ext || (_wcsicmp(ext,L".prn") && _wcsicmp(ext,L".prt"))) return 1;
    HANDLE file=CreateFileW(argv[2],GENERIC_READ,FILE_SHARE_READ,NULL,OPEN_EXISTING,FILE_FLAG_SEQUENTIAL_SCAN,NULL);
    LARGE_INTEGER bytes;
    if(file==INVALID_HANDLE_VALUE || !GetFileSizeEx(file,&bytes) || bytes.QuadPart<16)
        return fail(L"Cannot read a complete printer-ready file.");
    HANDLE device;
    if(!OpenPrinterW(argv[1],&device,NULL))return fail(L"Cannot open this Windows queue.");
    wchar_t title[]=L"Omega • OEM job", type[]=L"RAW";
    DOC_INFO_1W info={title,NULL,type};
    DWORD id=StartDocPrinterW(device,1,(LPBYTE)&info);
    if(!id)return fail(L"Queue rejected RAW printing.");
    static BYTE block[1024*1024];
    bool ok=StartPagePrinter(device)!=0;
    while(ok && bytes.QuadPart>0) {
        DWORD readBytes=0;
        ok=ReadFile(file,block,sizeof(block),&readBytes,NULL) && readBytes>0;
        for(DWORD pos=0;ok && pos<readBytes;) {
            DWORD sent=0;
            ok=WritePrinter(device,block+pos,readBytes-pos,&sent) && sent>0;
            pos+=sent;
        }
        bytes.QuadPart-=readBytes;
    }
    if(!ok || !EndPagePrinter(device) || !EndDocPrinter(device)) {
        AbortPrinter(device);
        return fail(L"Submission interrupted. Inspect the Windows queue and machine before retrying.");
    }
    ClosePrinter(device);
    CloseHandle(file);
    printf("%lu\n",(unsigned long)id);
    return 0;
}

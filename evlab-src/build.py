import sys
out = sys.argv[1] if len(sys.argv)>1 else 'v52_bundle.html'
s = open('head.html',encoding='utf-8').read() + open('style.css',encoding='utf-8').read() + '</style>' + open('mid.html',encoding='utf-8').read() + open('core.js',encoding='utf-8').read() + open('car3d.js',encoding='utf-8').read() + open('su7viewer.js',encoding='utf-8').read() + open('ui.js',encoding='utf-8').read() + open('trip.js',encoding='utf-8').read() + open('tail.html',encoding='utf-8').read()
open(out,'w',encoding='utf-8').write(s)
print(out, len(s.encode('utf-8')))

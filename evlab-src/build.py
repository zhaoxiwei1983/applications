import sys
out = sys.argv[1] if len(sys.argv)>1 else 'v49_bundle.html'
parts = ['head.html','style.css','mid.html','core.js','car3d.js','ui.js','trip.js','tail.html']
s = open('head.html',encoding='utf-8').read() + open('style.css',encoding='utf-8').read() + '</style>' + open('mid.html',encoding='utf-8').read() + open('core.js',encoding='utf-8').read() + open('car3d.js',encoding='utf-8').read() + open('ui.js',encoding='utf-8').read() + open('trip.js',encoding='utf-8').read() + open('tail.html',encoding='utf-8').read()
open(out,'w',encoding='utf-8').write(s)
print(out, len(s.encode('utf-8')))

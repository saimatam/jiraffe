from PIL import Image, ImageDraw
S=1024; W=34; Y=(255,205,40,255); K=(0,0,0,255); DX=40
img=Image.new("RGBA",(S,S),(0,0,0,0)); d=ImageDraw.Draw(img)
d.rounded_rectangle([16,16,S-16,S-16],radius=220,fill=Y,outline=K,width=W)
def P(x,y): return (x+DX,y)
def L(a,b):
    d.line([P(*a),P(*b)],fill=K,width=W)
    for p in (a,b): x,y=P(*p); d.ellipse([x-W/2,y-W/2,x+W/2,y+W/2],fill=K)
def E(x,y,r): x,y=P(x,y); d.ellipse([x-r,y-r,x+r,y+r],fill=K)
def R(b,rad): d.rounded_rectangle([b[0]+DX,b[1],b[2]+DX,b[3]],radius=rad,fill=Y,outline=K,width=W)
# legs & tail (behind body)
for x in (290,370,510,590): L((x,650),(x,890))
L((240,580),(175,720)); E(175,735,28)
# neck filled polygon
d.polygon([P(530,560),P(630,250),P(735,290),P(640,580)],fill=Y)
L((530,560),(630,260)); L((640,580),(735,300))
# ossicones
for x in (660,730): L((x,200),(x,120)); E(x,105,32)
# ear
L((615,225),(555,180))
# body & head on top
R([230,520,660,700],90); R([600,190,860,320],60)
# face
E(720,240,19); E(830,280,11)
# spots
for (x,y,r) in [(320,600,32),(430,625,38),(560,595,30),(620,430,24),(665,350,20)]: E(x,y,r)
img.save("assets/giraffe-1024.png")
img.resize((64,64),Image.LANCZOS).save("assets/giraffe-tray.png")

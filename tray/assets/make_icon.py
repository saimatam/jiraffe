# Draws the Jiraffe icon and the "nod" animation frames for the menu bar.
from PIL import Image, ImageDraw
S=1024; W=34; Y=(255,205,40,255); K=(0,0,0,255); DX=40
PIVOT=(600+DX,570)  # base of the neck: the head and neck turn around this point

def draw(angle=0):
    def layer(): return Image.new("RGBA",(S,S),(0,0,0,0))
    def tools(img):
        d=ImageDraw.Draw(img)
        def P(x,y): return (x+DX,y)
        def L(a,b):
            d.line([P(*a),P(*b)],fill=K,width=W)
            for p in (a,b): x,y=P(*p); d.ellipse([x-W/2,y-W/2,x+W/2,y+W/2],fill=K)
        def E(x,y,r): x,y=P(x,y); d.ellipse([x-r,y-r,x+r,y+r],fill=K)
        def R(b,rad): d.rounded_rectangle([b[0]+DX,b[1],b[2]+DX,b[3]],radius=rad,fill=Y,outline=K,width=W)
        return d,P,L,E,R
    base=layer(); d,P,L,E,R=tools(base)
    d.rounded_rectangle([16,16,S-16,S-16],radius=220,fill=Y,outline=K,width=W)
    for x in (290,370,510,590): L((x,650),(x,890))
    L((240,580),(175,720)); E(175,735,28)
    head=layer(); d,P,L,E,R=tools(head)
    d.polygon([P(530,560),P(630,250),P(735,290),P(640,580)],fill=Y)
    L((530,560),(630,260)); L((640,580),(735,300))
    for x in (660,730): L((x,200),(x,120)); E(x,105,32)
    L((615,225),(555,180))
    R([600,190,860,320],60)
    E(720,240,19); E(830,280,11)
    for (x,y,r) in [(620,430,24),(665,350,20)]: E(x,y,r)
    if angle: head=head.rotate(angle,resample=Image.BICUBIC,center=PIVOT)
    # keep the turned head inside the rounded square
    mask=Image.new("L",(S,S),0); ImageDraw.Draw(mask).rounded_rectangle([16+W,16+W,S-16-W,S-16-W],radius=200,fill=255)
    base.paste(head,(0,0),Image.composite(head,Image.new("RGBA",(S,S)),mask).split()[3])
    body=layer(); d,P,L,E,R=tools(body)
    R([230,520,660,700],90)
    for (x,y,r) in [(320,600,32),(430,625,38),(560,595,30)]: E(x,y,r)
    base.alpha_composite(body)
    return base

img=draw(); img.save("assets/giraffe-1024.png")
img.resize((64,64),Image.LANCZOS).save("assets/giraffe-tray.png")
for i,a in enumerate([-5,-10,-14]):
    draw(a).resize((64,64),Image.LANCZOS).save(f"assets/giraffe-nod-{i+1}.png")

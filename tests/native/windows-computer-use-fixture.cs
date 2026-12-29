using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;
class Fixture:Form {
 [StructLayout(LayoutKind.Sequential)] struct Input { public int Type; public Mouse Data; }
 [StructLayout(LayoutKind.Sequential)] struct Mouse { public int X,Y,Data,Flags,Time; public UIntPtr Extra; }
 [DllImport("user32.dll")] static extern uint SendInput(uint count, Input[] events, int size);
 [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
 [DllImport("shell32.dll",CharSet=CharSet.Unicode)] static extern int SetCurrentProcessExplicitAppUserModelID(string id);
 [STAThread] static void Main(string[] args){
  SetProcessDpiAwarenessContext(new IntPtr(-4));
  if(args.Length==1 && args[0]=="--activity"){
   for(int i=0;i<400;i++){ SendInput(1,new[]{new Input{Data=new Mouse{X=i%2==0?1:-1,Flags=1}}},Marshal.SizeOf(typeof(Input))); Thread.Sleep(20); } return;
  }
  SetCurrentProcessExplicitAppUserModelID("CodexDeck.NativeFixture.Test");
  Application.EnableVisualStyles(); Application.Run(new Fixture());
 }
 Fixture(){ Text="Deck native test"; ClientSize=new Size(460,260); StartPosition=FormStartPosition.Manual; Location=new Point(60,65);
 var input=new TextBox {Name="box", AccessibleName="Sample field", Location=new Point(30,35), Size=new Size(345,32),Text="Start"};
 var btn=new Button {Name="counter",Text="Clicks 0", Location=new Point(30,100), Size=new Size(165,50)};
 var label=new Label {Name="wheel",Text="Wheel 0", Location=new Point(30,180),Size=new Size(170,34)};
 var drag=new Panel {Name="drag",AccessibleName="Drag target", Location=new Point(240,100),Size=new Size(150,65),BackColor=Color.CornflowerBlue};
 var dragCount=new Label {Name="dragCount",Text="Drags 0",Location=new Point(230,180),Size=new Size(180,34)};
 bool down=false;int drags=0;drag.MouseDown+=delegate{down=true;};drag.MouseUp+=delegate{if(down)dragCount.Text="Drags "+(++drags);down=false;};
 Controls.Add(drag);Controls.Add(dragCount);
 int n=0; btn.Click+=delegate{btn.Text="Clicks "+(++n);}; MouseWheel+=delegate(object o, MouseEventArgs a){label.Text="Wheel "+a.Delta;};
 Controls.Add(input);Controls.Add(btn);Controls.Add(label);
 Shown+=delegate{Activate();input.Focus();};
 }
}

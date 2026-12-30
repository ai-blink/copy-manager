# 창에 WM_NCHITTEST 를 보내 각 점을 Windows 가 내용(1)과 제목 줄(2) 중 무엇으로 보는지 묻는다. 마우스·키보드 입력은 만들지 않는다.
Add-Type @'
using System;using System.Runtime.InteropServices;
public static class H{[StructLayout(LayoutKind.Sequential)]public struct R{public int L,T,Rr,B;}
[DllImport("user32.dll")]public static extern bool SetProcessDpiAwarenessContext(IntPtr v);
[DllImport("user32.dll")]public static extern bool GetWindowRect(IntPtr h,out R r);
[DllImport("user32.dll")]public static extern bool GetClientRect(IntPtr h,out R r);
[DllImport("user32.dll")]public static extern bool IsWindowVisible(IntPtr h);
[DllImport("user32.dll")]public static extern IntPtr SendMessageTimeout(IntPtr h,uint m,IntPtr w,IntPtr l,uint f,uint t,out IntPtr r);
public static string Run(long hw,string pts){var h=new IntPtr(hw);R r,c;GetWindowRect(h,out r);GetClientRect(h,out c);var sb=new System.Text.StringBuilder();
sb.Append((r.Rr-r.L)+"x"+(r.B-r.T)+" client "+c.Rr+"x"+c.B+" visible "+IsWindowVisible(h)+"|");
foreach(var p in pts.Split(';')){if(p=="")continue;var a=p.Split(',');int x=r.L+int.Parse(a[0]),y=r.T+int.Parse(a[1]);IntPtr o;
SendMessageTimeout(h,0x84,IntPtr.Zero,new IntPtr(((y&0xffff)<<16)|(x&0xffff)),2,3000,out o);sb.Append(o.ToInt64()+",");}return sb.ToString();}}
'@
[void][H]::SetProcessDpiAwarenessContext([IntPtr](-4))
while($null -ne ($line=[Console]::In.ReadLine())){$k=$line.IndexOf(' ');[Console]::Out.WriteLine([H]::Run([long]$line.Substring(0,$k),$line.Substring($k+1)));[Console]::Out.Flush()}

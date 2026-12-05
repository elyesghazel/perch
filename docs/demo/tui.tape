Output tui/tui.mp4
Set Shell bash
Set FontSize 20
Set Width 1920
Set Height 1080
Set Padding 30
Set Framerate 30
Set Theme "Builtin Dark"
Set TypingSpeed 70ms
Hide
Type ". /tmp/perch-demo/env.sh; export PATH=/tmp/perch-demo/rec:$PATH; cd ~/src/tidewater; export PS1='$ '; clear" Enter
Sleep 500ms
Show
Sleep 600ms
Type "perch -L server" Enter
Sleep 2.5s
Ctrl+B
Type "3"
Sleep 3s
Screenshot tui/tui-3.png
Ctrl+B
Type "2"
Sleep 2.5s
Screenshot tui/tui-2.png
Ctrl+B
Type "4"
Sleep 2.5s
Screenshot tui/tui-4.png

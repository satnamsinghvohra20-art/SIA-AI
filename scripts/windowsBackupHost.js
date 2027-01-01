// Windowless host for the SIA backup task on Windows. Keep the task visible
// in Task Scheduler, wait for Node to finish and report its actual exit code.
// This file is run by Windows Script Host, not by Node.
(function () {
  var fs = new ActiveXObject("Scripting.FileSystemObject");
  var shell = new ActiveXObject("WScript.Shell");
  var scripts = fs.GetParentFolderName(WScript.ScriptFullName);
  var root = fs.GetParentFolderName(fs.GetParentFolderName(scripts));
  var program = fs.BuildPath(scripts, "dailyMemoryBackup.js");
  var output = fs.BuildPath(root, "Automatic");
  if (WScript.Arguments.length !== 2) WScript.Quit(2);
  var node = WScript.Arguments.Item(0);
  var config = WScript.Arguments.Item(1);
  if (fs.GetFileName(node).toLowerCase() !== "node.exe" || fs.GetFileName(config) !== ".env") WScript.Quit(2);
  function quote(file) {
    if (/["%\r\n]/.test(file)) WScript.Quit(2);
    return '"' + file + '"';
  }
  var command = [quote(node), "--use-system-ca", quote(program), quote(config), quote(output)].join(" ");
  WScript.Quit(shell.Run(command, 0, true));
}());

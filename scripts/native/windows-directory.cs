// Win32 directory attributes and exclusive same-volume moves. Built into a small helper; no framework is bundled.
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

internal static class WindowsDirectory {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct FindData {
        public uint Attributes;
        public System.Runtime.InteropServices.ComTypes.FILETIME Creation;
        public System.Runtime.InteropServices.ComTypes.FILETIME Access;
        public System.Runtime.InteropServices.ComTypes.FILETIME Write;
        public uint SizeHigh, SizeLow, Reserved0, Reserved1;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string Name;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 14)] public string Alternate;
    }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr FindFirstFileW(string path, out FindData data);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool FindNextFileW(IntPtr handle, out FindData data);
    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool FindClose(IntPtr handle);

    private static string Quote(string value) {
        var text = new StringBuilder("\"");
        foreach (char character in value) {
            if (character == '"' || character == '\\') text.Append('\\').Append(character);
            else if (character < 32 || char.IsSurrogate(character)) text.Append("\\u").Append(((int)character).ToString("x4"));
            else text.Append(character);
        }
        return text.Append('"').ToString();
    }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool MoveFileExW(string from, string to, uint flags);
    private static string LongPath(string file) {
        if (file.StartsWith(@"\\?\")) return file;
        if (file.StartsWith(@"\\")) return @"\\?\UNC\" + file.Substring(2);
        if (file.Length < 3 || !char.IsLetter(file[0]) || file[1] != ':' || file[2] != '\\')
            throw new ArgumentException("Absolute path required");
        return @"\\?\" + file;
    }
    private static int Main(string[] args) {
        try {
            if (args.Length == 3 && args[0] == "--move-exclusive") {
                if (MoveFileExW(LongPath(args[1]), LongPath(args[2]), 0)) return 0;
                int code = Marshal.GetLastWin32Error();
                return code == 80 || code == 183 ? 10 : code == 17 ? 11 : 12;
            }
            if (args.Length != 1) throw new ArgumentException("One directory required");
            // Main supplies the canonical path. Legacy .NET GetFullPath rejects long paths.
            string directory = args[0];
            if (!(directory.StartsWith("\\\\") || (directory.Length >= 3 && char.IsLetter(directory[0]) && directory[1] == ':' && directory[2] == '\\')))
                throw new ArgumentException("Absolute directory required");
            if (!directory.StartsWith("\\\\?\\")) directory = directory.StartsWith("\\\\") ? "\\\\?\\UNC\\" + directory.Substring(2) : "\\\\?\\" + directory;
            FindData data;
            IntPtr handle = FindFirstFileW(directory.TrimEnd('\\') + "\\*", out data);
            if (handle == new IntPtr(-1)) {
                int error = Marshal.GetLastWin32Error();
                if (error == 2) { Console.Write("{\"entries\":[],\"truncated\":false}"); return 0; }
                throw new Win32Exception(error);
            }
            var output = new StringBuilder("{\"entries\":[");
            bool truncated = false;
            int count = 0;
            try {
                do {
                    if (data.Name == "." || data.Name == "..") continue;
                    if (count >= 100000) { truncated = true; break; }
                    if (count++ > 0) output.Append(',');
                    output.Append("{\"name\":").Append(Quote(data.Name)).Append(",\"attributes\":").Append(data.Attributes).Append('}');
                } while (FindNextFileW(handle, out data));
                int error = Marshal.GetLastWin32Error();
                if (!truncated && error != 18) throw new Win32Exception(error);
            } finally { FindClose(handle); }
            Console.OutputEncoding = new UTF8Encoding(false);
            Console.Write(output.Append("],\"truncated\":").Append(truncated ? "true}" : "false}").ToString());
            return 0;
        } catch (Exception error) { Console.Error.Write(error.Message); return 1; }
    }
}

// Adapted from DeepSeek Harness WindowCapture.cs. MIT, copyright (c) 2026 DeepSeek.
// See THIRD-PARTY-NOTICES.md in this directory.
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.WindowsRuntime;
using System.Threading;
using Windows.Foundation;
using Windows.Graphics.Capture;
using Windows.Graphics.DirectX;
using Windows.Graphics.DirectX.Direct3D11;
using Windows.Graphics.Imaging;
using Windows.Storage.Streams;

namespace CodexDeck.ComputerUse
{
    internal static class Capture
    {
        internal static bool Supported { get { return GraphicsCaptureSession.IsSupported(); } }

        internal static byte[] Png(IntPtr hwnd, Action check, Action<int, int> dimensions)
        {
            using (var device = Device())
            {
                var item = Item(hwnd);
                var size = item.Size;
                if (size.Width < 1 || size.Height < 1 || (long)size.Width * size.Height > 24000000)
                    throw new InvalidOperationException("Restore the window or reduce its size before capture.");
                using (var pool = Direct3D11CaptureFramePool.CreateFreeThreaded(device, DirectXPixelFormat.B8G8R8A8UIntNormalized, 2, size))
                using (var session = pool.CreateCaptureSession(item))
                {
                    // Keep Windows' capture border. It makes capture visible to the user.
                    if (Windows.Foundation.Metadata.ApiInformation.IsPropertyPresent("Windows.Graphics.Capture.GraphicsCaptureSession", "IsCursorCaptureEnabled"))
                        session.IsCursorCaptureEnabled = false;
                    check();
                    session.StartCapture();
                    var timer = Stopwatch.StartNew();
                    while (timer.ElapsedMilliseconds < 4000)
                    {
                        check();
                        using (var frame = pool.TryGetNextFrame())
                        {
                            if (frame != null)
                            {
                                if (frame.ContentSize.Width != size.Width || frame.ContentSize.Height != size.Height)
                                    throw new InvalidOperationException("Window changed. Capture again.");
                                using (var bitmap = Result(SoftwareBitmap.CreateCopyFromSurfaceAsync(frame.Surface), check))
                                using (var stream = new InMemoryRandomAccessStream())
                                {
                                    check();
                                    dimensions(bitmap.PixelWidth, bitmap.PixelHeight);
                                    var encoder = Result(BitmapEncoder.CreateAsync(BitmapEncoder.PngEncoderId, stream), check);
                                    encoder.SetSoftwareBitmap(bitmap);
                                    Wait(encoder.FlushAsync(), check);
                                    check();
                                    if (stream.Size > 10000000) throw new InvalidOperationException("Screenshot too large. Use a smaller window.");
                                    var bytes = new byte[(int)stream.Size];
                                    using (var reader = new DataReader(stream.GetInputStreamAt(0)))
                                    {
                                        if (Result<uint>(reader.LoadAsync((uint)bytes.Length), check) != (uint)bytes.Length)
                                            throw new InvalidOperationException("Incomplete screenshot. Capture again.");
                                        reader.ReadBytes(bytes);
                                    }
                                    return bytes;
                                }
                            }
                        }
                        Thread.Sleep(25);
                    }
                    throw new InvalidOperationException("No Windows Graphics Capture frame arrived. Restore the window and check whether capture is blocked.");
                }
            }
        }

        // Use IAsyncInfo directly so source installs also compile against the WinRT
        // metadata shipped with Windows, without downloading SDK projection assemblies.
        static void Wait(IAsyncInfo operation, Action check)
        {
            try
            {
                while (operation.Status == AsyncStatus.Started) { check(); Thread.Sleep(10); }
                if (operation.Status == AsyncStatus.Error) throw operation.ErrorCode;
                if (operation.Status == AsyncStatus.Canceled) throw new OperationCanceledException();
            }
            catch { operation.Cancel(); throw; }
        }
        static T Result<T>(IAsyncOperation<T> operation, Action check)
        {
            Wait(operation, check);
            try { return operation.GetResults(); }
            finally { operation.Close(); }
        }
        static void Wait(IAsyncAction operation, Action check)
        {
            Wait((IAsyncInfo)operation, check);
            try { operation.GetResults(); }
            finally { operation.Close(); }
        }

        static GraphicsCaptureItem Item(IntPtr hwnd)
        {
            int initialized = RoInitialize(1);
            if (initialized < 0 && initialized != unchecked((int)0x80010106)) Marshal.ThrowExceptionForHR(initialized);
            IntPtr name = IntPtr.Zero, pointer = IntPtr.Zero;
            IGraphicsCaptureItemInterop factory = null;
            try
            {
                name = WindowsRuntimeMarshal.StringToHString("Windows.Graphics.Capture.GraphicsCaptureItem");
                var interop = typeof(IGraphicsCaptureItemInterop).GUID;
                Marshal.ThrowExceptionForHR(RoGetActivationFactory(name, ref interop, out factory));
                var iid = new Guid("79C3F95B-31F7-4EC2-A464-632EF5D30760");
                Marshal.ThrowExceptionForHR(factory.CreateForWindow(hwnd, ref iid, out pointer));
                return (GraphicsCaptureItem)Marshal.GetObjectForIUnknown(pointer);
            }
            finally
            {
                if (pointer != IntPtr.Zero) Marshal.Release(pointer);
                if (factory != null) Marshal.ReleaseComObject(factory);
                if (name != IntPtr.Zero) WindowsRuntimeMarshal.FreeHString(name);
                if (initialized >= 0) RoUninitialize();
            }
        }

        static IDirect3DDevice Device()
        {
            IntPtr device = IntPtr.Zero, context = IntPtr.Zero, dxgi = IntPtr.Zero, projected = IntPtr.Zero;
            try
            {
                uint level;
                Marshal.ThrowExceptionForHR(D3D11CreateDevice(IntPtr.Zero, 1, IntPtr.Zero, 0x20, IntPtr.Zero, 0, 7, out device, out level, out context));
                var iid = new Guid("54EC77FA-1377-44E6-8C32-88FD5F44C84C");
                Marshal.ThrowExceptionForHR(Marshal.QueryInterface(device, ref iid, out dxgi));
                Marshal.ThrowExceptionForHR(CreateDirect3D11DeviceFromDXGIDevice(dxgi, out projected));
                return (IDirect3DDevice)Marshal.GetObjectForIUnknown(projected);
            }
            finally
            {
                if (projected != IntPtr.Zero) Marshal.Release(projected);
                if (dxgi != IntPtr.Zero) Marshal.Release(dxgi);
                if (context != IntPtr.Zero) Marshal.Release(context);
                if (device != IntPtr.Zero) Marshal.Release(device);
            }
        }

        [ComImport, Guid("3628E81B-3CAC-4C60-B7F4-23CE0E0C3356"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IGraphicsCaptureItemInterop
        {
            [PreserveSig] int CreateForWindow(IntPtr hwnd, ref Guid iid, out IntPtr result);
            [PreserveSig] int CreateForMonitor(IntPtr monitor, ref Guid iid, out IntPtr result);
        }
        [DllImport("combase.dll")] static extern int RoInitialize(uint type);
        [DllImport("combase.dll")] static extern void RoUninitialize();
        [DllImport("combase.dll")] static extern int RoGetActivationFactory(IntPtr name, ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out IGraphicsCaptureItemInterop factory);
        [DllImport("d3d11.dll")] static extern int D3D11CreateDevice(IntPtr adapter, uint driver, IntPtr software, uint flags, IntPtr levels, uint count, uint version, out IntPtr device, out uint level, out IntPtr context);
        [DllImport("d3d11.dll")] static extern int CreateDirect3D11DeviceFromDXGIDevice(IntPtr device, out IntPtr result);
    }
}

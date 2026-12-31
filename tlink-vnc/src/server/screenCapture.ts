import { Frame, Rect } from './pixels'
import { ScreenArea } from './screenInput'

/** Where the server gets pictures of the screen from. */
export interface ScreenSource {
    /** Calls back with each new picture until stop(). Rejects when the system doesn't allow it. */
    start: (show: (frame: Frame) => void, failed: (error: Error) => void) => Promise<void>
    stop: () => void
    /** The shared screen in the coordinates of the system's pointer. */
    area: () => ScreenArea
}

/** A screen of this computer, as Electron describes it. */
export interface Display {
    id: number
    label: string
    bounds: { x: number, y: number, width: number, height: number }
    scaleFactor: number
}

export const FRAMES_PER_SECOND = 12

declare const MediaStreamTrackProcessor: new (options: { track: MediaStreamTrack, maxBufferSize?: number }) => { readable: ReadableStream<VideoFrame> }

/** What it needs of @electron/remote. */
export interface Remote {
    desktopCapturer: { getSources: (options: { types: string[], thumbnailSize: { width: number, height: number } }) => Promise<{ id: string, display_id: string }[]> }
    /** Windows only. */
    screen: { dipToScreenRect: (window: null, rect: Display['bounds']) => Display['bounds'] }
}

/** One of this computer's screens, through Chromium's own screen capture. */
export class DisplayCapture implements ScreenSource {
    private stream: MediaStream | null = null
    private stopped = false

    constructor (
        private remote: Remote,
        private display: Display,
    ) { }

    async start (show: (frame: Frame) => void, failed: (error: Error) => void): Promise<void> {
        const sources = await this.remote.desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
        // Linux doesn't always say which is which.
        const source = sources.find(x => x.display_id === String(this.display.id)) ?? (sources.length === 1 ? sources[0] : null)
        if (!source) {
            throw new Error('The system doesn\'t give NexTerm this screen.')
        }
        const { width, height } = this.display.bounds
        this.stream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: {
                mandatory: {
                    chromeMediaSource: 'desktop',
                    chromeMediaSourceId: source.id,
                    // In the size of the windows on it, not of a high-resolution screen's dots: a quarter of the data.
                    maxWidth: width,
                    maxHeight: height,
                    maxFrameRate: FRAMES_PER_SECOND,
                },
            } as MediaTrackConstraints,
        })
        if (this.stopped) {
            this.stop()
            return
        }
        const [track] = this.stream.getVideoTracks()
        track.addEventListener('ended', () => {
            if (!this.stopped) {
                failed(new Error('The system ended the screen capture.'))
            }
        })
        void this.read(track, show).catch(error => {
            if (!this.stopped) {
                failed(error instanceof Error ? error : new Error(String(error)))
            }
        })
    }

    private async read (track: MediaStreamTrack, show: (frame: Frame) => void): Promise<void> {
        // Unlike a <video>, it also delivers while the window is hidden.
        const reader = new MediaStreamTrackProcessor({ track, maxBufferSize: 1 }).readable.getReader()
        const canvas = new OffscreenCanvas(1, 1)
        const context = canvas.getContext('2d', { willReadFrequently: true, alpha: false })!
        while (!this.stopped) {
            const { done, value: picture } = await reader.read()
            if (done) {
                return
            }
            const { displayWidth: width, displayHeight: height } = picture
            if (canvas.width !== width || canvas.height !== height) {
                Object.assign(canvas, { width, height })
            }
            context.drawImage(picture, 0, 0, width, height)
            picture.close()
            show({ width, height, pixels: new Uint32Array(context.getImageData(0, 0, width, height).data.buffer) })
        }
    }

    stop (): void {
        this.stopped = true
        this.stream?.getTracks().forEach(x => x.stop())
        this.stream = null
    }

    area (): ScreenArea {
        const { bounds, scaleFactor } = this.display
        if (process.platform === 'win32') {
            return this.remote.screen.dipToScreenRect(null, bounds)
        }
        if (process.platform === 'linux') {
            return { x: bounds.x * scaleFactor, y: bounds.y * scaleFactor, width: bounds.width * scaleFactor, height: bounds.height * scaleFactor }
        }
        return bounds
    }
}

/** A part of a picture as JPEG. */
export async function encodeJpeg (frame: Frame, rect: Rect, quality: number): Promise<Buffer> {
    const image = new ImageData(rect.width, rect.height)
    const pixels = new Uint32Array(image.data.buffer)
    for (let y = 0; y < rect.height; y++) {
        const start = (rect.y + y) * frame.width + rect.x
        pixels.set(frame.pixels.subarray(start, start + rect.width), y * rect.width)
    }
    const canvas = new OffscreenCanvas(rect.width, rect.height)
    canvas.getContext('2d', { alpha: false })!.putImageData(image, 0, 0)
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality })
    return Buffer.from(await blob.arrayBuffer())
}

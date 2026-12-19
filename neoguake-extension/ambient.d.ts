import '@girs/gjs';
import '@girs/gjs/dom';
import '@girs/gnome-shell/ambient';

declare module '@girs/clutter-51' {
  export namespace Clutter {
    interface Actor {
      ease(props: {
        translation_x?: number;
        translation_y?: number;
        duration?: number;
        mode?: Clutter.AnimationMode;
        onComplete?: () => void;
        onStopped?: (isFinished: boolean) => void;
      }): void;
    }
  }
}

declare module '@girs/clutter-51/clutter-51' {
  export namespace Clutter {
    interface Actor {
      ease(props: {
        translation_x?: number;
        translation_y?: number;
        duration?: number;
        mode?: Clutter.AnimationMode;
        onComplete?: () => void;
        onStopped?: (isFinished: boolean) => void;
      }): void;
    }
  }
}

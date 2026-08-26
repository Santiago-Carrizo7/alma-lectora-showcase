/**
 * Selector de cámara trasera con heurística para evitar lentes ultra-wide sin foco cercano
 * y manejo del ciclo de vida del stream en dispositivos móviles.
 */

import React, { useEffect, useRef, useState } from 'react';
import { Html5Qrcode, Html5QrcodeSupportedFormats, type CameraDevice } from 'html5-qrcode';

interface BarcodeScannerProps {
  isOpen: boolean;
  onClose: () => void;
  onScanSuccess: (barcode: string) => void;
}

export function BarcodeScanner({ isOpen, onClose, onScanSuccess }: BarcodeScannerProps) {
  const [cameras, setCameras] = useState<CameraDevice[]>([]);
  const [selectedCameraId, setSelectedCameraId] = useState<string>('');
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const isStoppingRef = useRef(false);

  const stopScanner = async () => {
    if (scannerRef.current && !isStoppingRef.current) {
      isStoppingRef.current = true;
      try {
        await scannerRef.current.stop();
        scannerRef.current.clear();
      } catch (err) {
        console.error('[Scanner Stop Error]', err);
      } finally {
        // En móviles, algunas versiones de WebKit/Blink mantienen el sensor activo si no se detienen los tracks manualmente
        try {
          const videoElements = document.querySelectorAll<HTMLVideoElement>('#scanner-reader video');
          videoElements.forEach((video) => {
            if (video.srcObject && 'getTracks' in (video.srcObject as MediaStream)) {
              (video.srcObject as MediaStream).getTracks().forEach((track) => track.stop());
            }
          });
        } catch (_) {}

        scannerRef.current = null;
        isStoppingRef.current = false;
      }
    }
  };

  useEffect(() => {
    let isMounted = true;
    if (!isOpen) return;

    const elementId = 'scanner-reader';

    const initScanner = async () => {
      try {
        let devices: CameraDevice[] = [];
        try {
          devices = await Html5Qrcode.getCameras();
          if (isMounted && devices?.length > 0) {
            setCameras(devices);
          }
        } catch (err) {
          console.warn('[getCameras Warning]', err);
        }

        if (!isMounted) return;

        let targetCameraId = selectedCameraId;

        if (!targetCameraId && devices.length > 0) {
          const rearCameras = devices.filter((d) => {
            const label = d.label.toLowerCase();
            return !label.includes('front') && !label.includes('selfie') && !label.includes('user');
          });

          const candidates = rearCameras.length > 0 ? rearCameras : devices;

          // facingMode: 'environment' suele elegir el lente 0.5x en Android; buscamos el sensor 1X
          const mainRear = candidates.find((d) => {
            const label = d.label.toLowerCase();
            const isRear = label.includes('back') || label.includes('rear') || label.includes('trasera') || label.includes('0');
            const isWideOrMacro = label.includes('ultra') || label.includes('wide') || label.includes('0.5') || label.includes('macro') || label.includes('depth');
            return isRear && !isWideOrMacro;
          }) || candidates.find((d) => {
            const label = d.label.toLowerCase();
            return !label.includes('ultra') && !label.includes('wide') && !label.includes('0.5') && !label.includes('macro');
          }) || candidates[0];

          targetCameraId = mainRear.id;
          setSelectedCameraId(targetCameraId);
        }

        const scanner = new Html5Qrcode(elementId, {
          formatsToSupport: [Html5QrcodeSupportedFormats.EAN_13],
          verbose: false,
        });

        scannerRef.current = scanner;
        isStoppingRef.current = false;

        const cameraConfig = targetCameraId
          ? { deviceId: { exact: targetCameraId } }
          : { facingMode: 'environment' };

        await scanner.start(
          cameraConfig,
          {
            fps: 15,
            qrbox: (viewWidth, viewHeight) => {
              // Recuadro horizontal proporcional al código de barras
              const width = Math.min(viewWidth * 0.85, 340);
              const height = Math.min(viewHeight * 0.45, 180);
              return { width: Math.floor(width), height: Math.floor(height) };
            },
          },
          (decodedText) => {
            if (!isMounted) return;

            if (typeof window !== 'undefined' && 'vibrate' in navigator) {
              try {
                navigator.vibrate?.([80, 40, 80]);
              } catch (_) {}
            }

            stopScanner().then(() => {
              onScanSuccess(decodedText);
              onClose();
            });
          },
          () => {}
        );
      } catch (err) {
        console.error('[Scanner Start Error]', err);
      }
    };

    const timer = setTimeout(initScanner, 150);

    return () => {
      isMounted = false;
      clearTimeout(timer);
      stopScanner();
    };
  }, [isOpen, selectedCameraId]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black flex flex-col justify-between">
      <div id="scanner-reader" className="w-full h-full object-cover" />
      {/* Controles de linterna y HUD visual omitidos por brevedad */}
    </div>
  );
}
